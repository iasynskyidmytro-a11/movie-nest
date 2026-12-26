'use client';

import React from 'react';
import '../../styles/glitch.css';

interface GlitchProps {
    children: React.ReactNode;
    fontSize?: number;
    /** The title does not break: its letters are at most this share of the width of the window. */
    maxVw?: number;
    animated?: boolean;
}

export function Glitch({ children, fontSize, maxVw, animated = true }: GlitchProps) {
    const classNames = ['glitch-text'];
    if (!animated) classNames.push('no-animation');

    const size = fontSize ? `calc(${fontSize} * var(--design-px, 1px))` : undefined;

    return (
        <div className="glitch-container">
      <span
          className={classNames.join(' ')}
          data-text={children as string}
          style={{ fontSize: size && maxVw ? `min(${size}, ${maxVw}vw)` : size }}
      >
        {children}
      </span>
        </div>
    );
}