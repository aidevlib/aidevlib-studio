import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/theme.css'
import { registerBuiltinStudioExtensions } from '@studio-prototype-extension'
import { App } from './App'

registerBuiltinStudioExtensions()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
