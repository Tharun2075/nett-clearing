"use client";

import { useEffect, useState } from "react";

export function ThemeToggle() {
  const [theme, setTheme] = useState<"light" | "dark" | null>(null);
  useEffect(() => {
    const saved = localStorage.getItem("nett-theme");
    const t = saved === "dark" || saved === "light" ? saved : matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    document.documentElement.dataset.theme = t;
    setTheme(t);
  }, []);
  const flip = () => {
    const t = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = t;
    localStorage.setItem("nett-theme", t);
    setTheme(t);
  };
  return (
    <button type="button" className="ghost" onClick={flip} aria-label="Switch between light and dark">
      {theme === "dark" ? "Light" : "Dark"}
    </button>
  );
}
