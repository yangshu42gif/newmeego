import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { LocaleProvider } from '@douyinfe/semi-ui'
import '@douyinfe/semi-ui/dist/css/semi.min.css'
import './index.css'
import App from './App.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LocaleProvider locale="zh-CN">
      <App />
    </LocaleProvider>
  </StrictMode>,
)
