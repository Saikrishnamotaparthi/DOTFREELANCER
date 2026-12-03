"use client";

import React from "react";

interface CardProps {
  children: React.ReactNode;
  className?: string;
  heavy?: boolean;
  onClick?: () => void;
}

export default function Card({ children, className = "", heavy = false, onClick }: CardProps) {
  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!onClick) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onClick();
    }
  };

  return (
    <div
      onClick={onClick}
      onKeyDown={onClick ? handleKeyDown : undefined}
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
      className={`
        ${heavy ? "glass-panel-heavy" : "glass-panel"} 
        rounded-2xl p-6 shadow-xl transition-all duration-300
        ${onClick ? "cursor-pointer hover:border-brand-primary/30 hover:shadow-brand-primary/5 hover:shadow-2xl focus:outline-none focus:ring-2 focus:ring-brand-accent/50" : ""}
        ${className}
      `}
    >
      {children}
    </div>
  );
}
