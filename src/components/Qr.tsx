"use client";

import { useEffect, useState } from "react";
import QRCode from "qrcode";

/**
 * A QR code. In a file of its own so that only the screens that show one (the big screen and
 * the host's) download the library that draws it: the phone's page never does.
 */
export function Qr({ value, className }: { value: string; className?: string }) {
  const [svg, setSvg] = useState("");
  useEffect(() => {
    QRCode.toString(value, { type: "svg", margin: 1, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#ffffff" } })
      .then(setSvg)
      .catch(() => setSvg(""));
  }, [value]);
  return <div className={className} dangerouslySetInnerHTML={{ __html: svg }} />;
}
