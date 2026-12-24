import { StrictMode, useEffect } from "react"
import { createRoot } from "react-dom/client"

import "./index.css"

import { PrototypeBar } from "./prototype/prototype-bar"
import { useSettings } from "./prototype/settings"
import { loadRecording, useReplay } from "./session/replay"
import { VariantA } from "./variants/variant-a"
import { VariantB } from "./variants/variant-b"
import { VariantC } from "./variants/variant-c"

// Three variants of the session view, switchable via `?variant=`, replaying a recorded Claude Code session.
function App() {
  const { theme, variant } = useSettings()
  const { session } = useReplay()
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark")
  }, [theme])
  const Variant = { A: VariantA, B: VariantB, C: VariantC }[variant]
  return (
    <div className="flex h-dvh flex-col">
      <main className="min-h-0 flex-1">
        {session ? <Variant key={session.id} session={session} /> : <p className="p-6 text-sm text-muted-foreground">Reading the recording</p>}
      </main>
      <PrototypeBar />
    </div>
  )
}

void loadRecording()
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
