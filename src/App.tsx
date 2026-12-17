import './styles/digging.css'
import { useEffect, useState } from 'react'
import { initTelegramApp } from './lib/telegram'
import { authenticate } from './lib/auth'
import { joinAppPresence } from './lib/presence'
import { RadioScreen } from './screens/RadioScreen'
import { AdminLibrary } from './screens/AdminLibrary'
import { AdminRadioControls } from './screens/AdminRadioControls'
import { GridScreen } from './screens/GridScreen'
import { DiggingScreen } from './screens/DiggingScreen'
import { addDigFind, readDigging, removeDigFind, sharedDigFind, writeDigging, type DigTrack } from './lib/digging'
import { ErrorBoundary } from './components/ErrorBoundary'
import { Splash } from './components/Splash'

type Tab = 'radio' | 'grid' | 'digging' | 'library' | 'controls'

export default function App() {
  const [isAdmin, setIsAdmin] = useState(false)
  const [shared] = useState(sharedDigFind)
  const [tab, setTab] = useState<Tab>(shared ? 'digging' : 'radio')
  const [finds, setFinds] = useState(readDigging)
  const [storageFailed, setStorageFailed] = useState(false)
  const digIds = new Set(finds.map((f) => f.id))
  function saveFind(track: DigTrack) { setFinds((list) => addDigFind(list, track)) }
  function deleteFind(id: string) { setFinds((list) => removeDigFind(list, id)) }
  useEffect(() => { setStorageFailed(!writeDigging(finds)) }, [finds])
  const [ready, setReady] = useState(false)

  useEffect(() => {
    initTelegramApp()
    // Counts this client in the admin's "Открыли приложение" number.
    joinAppPresence()
    authenticate().then((result) => {
      setIsAdmin(result.isAdmin)
      setReady(true)
    })
  }, [])

  if (!ready) return <Splash ready={false} />

  return (
    <div className="app">
      <Splash ready />
      {/* Always mounted, hidden via CSS rather than conditionally rendered
          like the other tabs — RadioScreen owns the live <audio> element and
          its connection state. An admin bouncing to Библиотека/Управление
          and back (a completely normal workflow — e.g. to hit Skip) used to
          unmount it entirely, silently killing playback; they'd come back
          to a reset Play button with no indication why, which reads as
          "broken" rather than "you switched tabs". Keeping it mounted lets
          the stream keep playing in the background across every tab. */}
      <div style={{ display: tab === 'radio' ? 'contents' : 'none' }}>
        <ErrorBoundary label="Эфир">
          <RadioScreen onOpenGrid={() => setTab('grid')} onOpenDigging={() => setTab('digging')} onDig={saveFind} digIds={digIds} />
        </ErrorBoundary>
      </div>
      {tab === 'library' && isAdmin && (
        <ErrorBoundary label="Библиотека">
          <div className="bfm-admin">
            <header className="bfm__head">
              BIGUNDER FM
              <br />
              Admin
            </header>
            <AdminLibrary />
          </div>
        </ErrorBoundary>
      )}
      {tab === 'controls' && isAdmin && (
        <ErrorBoundary label="Управление">
          <div className="bfm-admin">
            <header className="bfm__head">
              BIGUNDER FM
              <br />
              Admin
            </header>
            <AdminRadioControls />
          </div>
        </ErrorBoundary>
      )}
      {tab === 'grid' && (
        <ErrorBoundary label="Сетка">
          <GridScreen onDig={saveFind} digIds={digIds} onOpenDigging={() => setTab('digging')} />
        </ErrorBoundary>
      )}

      {tab === 'digging' && (
        <ErrorBoundary label="DIGGING">
          <DiggingScreen finds={finds} shared={shared} onSave={saveFind} onRemove={deleteFind} onOpenRadio={() => setTab('radio')} storageFailed={storageFailed} />
        </ErrorBoundary>
      )}

      <nav className="app__admin-nav bfm-nav--digging">
        <button className={tab === 'radio' ? 'is-active' : ''} onClick={() => setTab('radio')}>
          Эфир
        </button>
        <button className={tab === 'grid' ? 'is-active' : ''} onClick={() => setTab('grid')}>
          Сетка
        </button>
        <button className={tab === 'digging' ? 'is-active' : ''} onClick={() => setTab('digging')}>
          DIGGING{finds.length > 0 && <span className="bfm-nav__dig-count"> {finds.length}</span>}
        </button>
        {isAdmin && (
          <button className={tab === 'library' ? 'is-active' : ''} onClick={() => setTab('library')}>
            Библиотека
          </button>
        )}
        {isAdmin && (
          <button className={tab === 'controls' ? 'is-active' : ''} onClick={() => setTab('controls')}>
            Админ
          </button>
        )}
      </nav>
    </div>
  )
}

