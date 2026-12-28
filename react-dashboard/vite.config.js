import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const page = (path) => fileURLToPath(new URL(path, import.meta.url))

// https://vite.dev/config/
// Default base is "/" for Vercel (served from the domain root). The GitHub
// Pages deploy (served from a subpath) overrides this at build time with
// `vite build --base=/gbe-fleet-tracker/dashboard-react/` instead of baking
// the subpath in here, so one codebase serves both targets correctly.
//
// Two pages: the dashboard, and the supervisors' portal at /supervisor-portal/
// with its own JS, so no admin code reaches a supervisor.
export default defineConfig({
  plugins: [react()],
  base: '/',
  build: { rollupOptions: { input: { main: page('./index.html'), portal: page('./supervisor-portal/index.html') } } },
})
