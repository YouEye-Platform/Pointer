"use client";

import Image from "next/image";
import { useState } from "react";
import { brandIcon } from "@/lib/brand-icons";


/** A provider's mark: its brand icon, an app's own icon (`src`, a provider an app brings), else its initials. */
export function IconAvatar({ iconKey, name, size = 28, src }: { iconKey?: string | null; name: string; size?: number; src?: string | null }) {
  const [failedSrc, setFailedSrc] = useState<string>();
  const { normalized, file } = brandIcon(iconKey);
  const own = src && src !== failedSrc ? src : undefined;
  const brand = file && `/icons/brands/${file}`;
  const branded = !src && brand && brand !== failedSrc ? brand : null;
  if (own) return <span className="icon-avatar" data-icon-kind="app" style={{ width: size, height: size }} aria-label={name} title={name}>
    {/* This URL belongs to the host. The embedded next/image shim resolves bundled artwork under Pointer's asset base. */}
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img src={own} alt="" width={size} height={size} onError={() => setFailedSrc(own)} />
  </span>;

  const initials = name.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu)
    ?.slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase();

  return (
    <span
      className="icon-avatar"
      data-icon-kind={branded ? "brand" : "generic"}
      data-icon-tone={branded && !file.endsWith("-color.svg") ? "monochrome" : undefined}
      data-icon-key={branded ? normalized : undefined}
      style={{ width: size, height: size }}
      aria-label={name}
      title={name}
    >
      {branded ? (
        <Image
          src={branded}
          alt=""
          width={size}
          height={size}
          unoptimized
          onError={() => setFailedSrc(branded)}
        />
      ) : (
        <span aria-hidden="true" className="provider-monogram">{initials || "?"}</span>
      )}
    </span>
  );
}
