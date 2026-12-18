'use client';

import React from 'react';
import '../../styles/glitch.css';

interface GlitchProps {
    children: React.ReactNode;
    fontSize?: number;
    animated?: boolean;
}

export function Glitch({ children, fontSize, animated = true }: GlitchProps) {
    const classNames = ['glitch-text'];
    if (!animated) classNames.push('no-animation');

    return (
        <div className="glitch-container">
      <span
          className={classNames.join(' ')}
          data-text={children as string}
          style={{ fontSize: fontSize ? `calc(${fontSize} * var(--design-px, 1px))` : undefined }}
      >
        {children}
      </span>
        </div>
    );
}