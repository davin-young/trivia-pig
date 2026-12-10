/**
 * A buzz in the hand. Android has navigator.vibrate. Safari on iPhone has no vibrate at all,
 * but since iOS 18 toggling a native switch control gives a light system tap, so on iPhone we
 * flip a hidden switch once per pulse. It is the only web haptic iOS offers; iOS may skip it
 * when nobody is touching the screen, so screens should never rely on it alone.
 */
let toggle: HTMLLabelElement | null = null;

function iosToggle(): HTMLLabelElement | null {
  if (typeof document === "undefined") return null;
  if (toggle?.isConnected) return toggle;
  const label = document.createElement("label");
  label.setAttribute("aria-hidden", "true");
  label.style.cssText = "position:fixed;left:-9999px;top:0;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.setAttribute("switch", "");
  input.tabIndex = -1;
  label.appendChild(input);
  document.body.appendChild(label);
  toggle = label;
  return label;
}

export function haptic(pattern: number | number[]): void {
  if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
    navigator.vibrate(pattern);
    return;
  }
  const label = iosToggle();
  if (!label) return;
  // One tap per "on" segment of the pattern (vibrate patterns alternate on, off, on…).
  const steps = Array.isArray(pattern) ? pattern : [pattern];
  let t = 0;
  steps.forEach((ms, i) => {
    if (i % 2 === 0) setTimeout(() => label.click(), t);
    t += ms;
  });
}
