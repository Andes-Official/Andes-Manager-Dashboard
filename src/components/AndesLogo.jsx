import React from 'react';

export default function AndesLogo({ size = 34, style = {}, className = '' }) {
  return (
    <img
      src="/andes-logo.svg"
      alt="Andes"
      width={size}
      height={size}
      className={className}
      style={{
        display: 'block',
        width: size,
        height: size,
        objectFit: 'contain',
        flexShrink: 0,
        ...style,
      }}
    />
  );
}
