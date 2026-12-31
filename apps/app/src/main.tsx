import React from 'react'
import { isTauri } from '@tauri-apps/api/core'
import ReactDOM from 'react-dom/client'
import App from './App'
import './styles.css'
import { initializeAndroidWindowInsets } from './lib/android-window-insets'
import { initAudioPlayback } from './store/audio-store'

initializeAndroidWindowInsets()
if (isTauri()) initAudioPlayback()

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
