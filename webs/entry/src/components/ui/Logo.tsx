import React from "react";
import Image from "next/image";

interface LogoProps {
  className?: string;
  size?: "sm" | "md" | "lg" | "xl";
  showText?: boolean;
}

export default function Logo({ className = "", size = "md", showText = true }: LogoProps) {
  const sizeConfig = {
    sm: { className: "h-6 w-6", px: 24 },
    md: { className: "h-9 w-9", px: 36 },
    lg: { className: "h-14 w-14", px: 56 },
    xl: { className: "h-20 w-20", px: 80 },
  };

  const { className: dimClass, px } = sizeConfig[size];

  return (
    <div className={`flex items-center gap-3 select-none ${className}`}>
      <Image
        src="/logo.png"
        alt="dotentry Logo"
        width={px}
        height={px}
        priority
        className={`${dimClass} glow-glow transition-all duration-300 hover:scale-105 object-contain`}
      />

      {showText && (
        <span className="font-mono font-black tracking-tighter text-white">
          <span className="bg-gradient-to-r from-brand-accent to-brand-primary bg-clip-text text-transparent glow-text-cyan">
            dot
          </span>
          <span className="bg-gradient-to-r from-white to-slate-300 bg-clip-text text-transparent">
            entry
          </span>
        </span>
      )}
    </div>
  );
}
