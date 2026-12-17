import { useEffect, useRef, useState } from 'react'
import { copyDigLink, createDigLink, digCode, digDate, type DigFind, type DigTrack } from '../lib/digging'
import { drawDigCard } from '../lib/diggingCard'

interface Props {
  finds: DigFind[]
  shared: DigFind | null
  onSave: (track: DigTrack) => void
  onRemove: (id: string) => void
  onOpenRadio: () => void
  storageFailed: boolean
}

export function DiggingScreen({ finds, shared, onSave, onRemove, onOpenRadio, storageFailed }: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(shared?.id ?? null)
  const [notice, setNotice] = useState('')
  const [blob, setBlob] = useState<Blob | null>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const selected = finds.find((f) => f.id === selectedId) ?? (shared?.id === selectedId ? shared : null)
  const isMine = !!selected && finds.some((row) => row.id === selected.id)

  useEffect(() => {
    if (!selected || !canvas.current) { setBlob(null); return }
    let stopped = false
    const render = async () => {
      try {
        try { await document.fonts.ready } catch { /* use fallback font */ }
        if (stopped || !canvas.current) return
        drawDigCard(canvas.current, selected)
        canvas.current.toBlob((result) => { if (!stopped) setBlob(result) }, 'image/png')
      } catch { if (!stopped) setNotice('Не удалось создать изображение.') }
    }
    setBlob(null)
    void render()
    return () => { stopped = true }
  }, [selected])

  function select(id: string | null) { setNotice(''); setSelectedId(id) }
  async function copyLink() {
    if (!selected) return
    const ok = await copyDigLink(createDigLink(selected))
    setNotice(ok ? 'Ссылка скопирована' : 'Не удалось скопировать ссылку')
  }
  function downloadImage() {
    if (!blob || !selected) return
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url; a.download = `BIGUNDER_DIGGING_${digCode(selected.id)}.png`
    document.body.appendChild(a); a.click(); a.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
    setNotice('Карточка готова к скачиванию')
  }
  async function shareImage() {
    if (!selected || !blob) return
    try {
      const file = new File([blob], `BIGUNDER_DIGGING_${digCode(selected.id)}.png`, { type: 'image/png' })
      const data = { files: [file], title: 'BIGUNDER FM · DIGGING', text: `${selected.artist} — ${selected.title}\n${createDigLink(selected)}` }
      if (navigator.share && navigator.canShare?.({ files: [file] })) {
        await navigator.share(data)
        return
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return
    }
    downloadImage()
  }
  async function shareLink() {
    if (!selected) return
    const data = { title: 'BIGUNDER FM · DIGGING', text: `${selected.artist} — ${selected.title}`, url: createDigLink(selected) }
    try {
      if (navigator.share) { await navigator.share(data); return }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return
    }
    await copyLink()
  }
  return (
    <div className="bfm bfm-digging">
      <header className="bfm__head">BIGUNDER FM<br/>DIGGING ARCHIVE</header>
      <div className="digging__bar"><span>МОЯ КОЛЛЕКЦИЯ</span><strong>ТРЕКОВ · {finds.length}</strong></div>
      {storageFailed && <p className="digging__notice" role="status">Хранилище недоступно. Находки сохранятся только до закрытия страницы.</p>}
      {selected ? (
        <section className="digging__detail">
          <div className="digging__detail-top">
            <button type="button" onClick={() => select(null)}>← КОЛЛЕКЦИЯ</button>
            <span>{isMine ? 'МОЯ НАХОДКА' : 'НАХОДКА ИЗ BIGUNDER'}</span>
          </div>
          <div className="digging__card-preview"><canvas ref={canvas} aria-label={`Карточка ${selected.artist} — ${selected.title}`}/></div>
          <div className="digging__detail-actions">
            {!isMine && <button className="digging__primary" onClick={() => onSave(selected)}>+ В МОЮ КОЛЛЕКЦИЮ</button>}
            <button className="digging__primary" disabled={!blob} onClick={shareImage}>ПОДЕЛИТЬСЯ КАРТОЧКОЙ ↗</button>
            <div className="digging__action-row">
              <button onClick={shareLink}>ПОДЕЛИТЬСЯ ССЫЛКОЙ</button>
              <button disabled={!blob} onClick={downloadImage}>СКАЧАТЬ PNG</button>
            </div>
            <button onClick={copyLink}>СКОПИРОВАТЬ ССЫЛКУ</button>
            {notice && <p role="status" className="digging__notice">{notice}</p>}
            <button type="button" onClick={onOpenRadio}>СЛУШАТЬ ЭФИР →</button>
            {isMine && <button className="digging__remove" onClick={() => { onRemove(selected.id); select(null) }}>УБРАТЬ ИЗ КОЛЛЕКЦИИ</button>}
          </div>
        </section>
      ) : (
        <>
          {shared && !finds.some((f) => f.id === shared.id) && <button className="digging__shared" onClick={() => select(shared.id)}>ОТКРЫТЬ НАХОДКУ ПО ССЫЛКЕ →</button>}
          {finds.length === 0 ? (
            <section className="digging__empty">
              <div className="digging__empty-record" aria-hidden="true"><span>01</span></div>
              <h2>ПЕРВАЯ<br/>НАХОДКА</h2>
              <p>Нажми + DIG в эфире или + в сетке. Здесь появится карточка трека для Stories.</p>
              <button className="digging__primary" onClick={onOpenRadio}>В ЭФИР →</button>
            </section>
          ) : (
            <ol className="digging__list">
              {finds.map((f) => (
                <li key={f.id}>
                  <button type="button" className="digging__entry" onClick={() => select(f.id)}>
                    <div className="digging__stamp" aria-hidden="true"><span>BFM</span><small>{digCode(f.id).slice(0,4)}</small></div>
                    <div className="digging__entry-text"><strong>{f.artist}</strong><span>{f.title}</span><small>{digDate(f.foundAt)}{f.slot && ' · ' + f.slot}</small></div>
                    <span className="digging__arrow" aria-hidden="true">↗</span>
                  </button>
                </li>
              ))}
            </ol>
          )}
          <p className="digging__hint">Коллекция хранится на этом устройстве.</p>
        </>
      )}
    </div>
  )
}
