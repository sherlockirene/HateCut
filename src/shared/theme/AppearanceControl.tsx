import { SunMoon } from "lucide-react";
import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import { applyAppearance, readAppearance, saveAppearance, type Appearance } from "./appearance";
import "./AppearanceControl.css";

const AppearanceContext = createContext<{ choice: Appearance; choose(value: Appearance): void } | null>(null);

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const [choice, setChoice] = useState<Appearance>(() => {
    try { return readAppearance(window.localStorage); } catch { return "system"; }
  });
  useLayoutEffect(() => {
    const system = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => applyAppearance(document.documentElement, choice, system.matches);
    sync();
    system.addEventListener("change", sync);
    return () => system.removeEventListener("change", sync);
  }, [choice]);
  return <AppearanceContext.Provider value={{ choice, choose(value) {
    setChoice(value);
    try { saveAppearance(value, window.localStorage); } catch { /* Session preference still applies. */ }
  } }}>{children}</AppearanceContext.Provider>;
}

export function AppearanceControl({ compact = false }: { compact?: boolean } = {}) {
  const appearance = useContext(AppearanceContext);
  if (!appearance) return null;
  const select = <select className="appearance-control" aria-label="界面外观" title="界面外观" value={appearance.choice}
    onChange={(event) => appearance.choose(event.currentTarget.value as Appearance)}>
    <option value="system">跟随系统</option>
    <option value="light">浅色</option>
    <option value="dark">深色</option>
  </select>;
  return compact ? <div className="appearance-icon"><SunMoon size={16} aria-hidden />{select}</div> : select;
}
