// Decod design-system preset over React Bits GlideSelect — the app's animated dropdown.
// Pilot surface: SYS_CONFIG Target_Language; roll out to other .select-group selects after sign-off.
import React from 'react';
// @ts-ignore — JS component (React Bits GlideSelect, open-source variant + marked local deviations)
import GlideSelect from './GlideSelect';
import './DecodSelect.css';

export function DecodSelect({ options, value, onChange, ariaLabel, maxMenuHeight = 280 }: {
  options: readonly string[];
  value: string;
  onChange: (v: string) => void;
  ariaLabel: string;
  maxMenuHeight?: number;
}) {
  return (
    <div className="decod-select">
      <GlideSelect
        options={options as string[]}
        value={value}
        onChange={(v: string) => onChange(v)}
        ariaLabel={ariaLabel}
        showTags={false}
        accentColor="#00f3ff"
        surfaceColor="#0a0a0c"
        highlightColor="rgba(0,243,255,0.12)"
        textColor="#d4d4d8"
        size="md"
        radius={6}
        menuWidth={220}
        glideDuration={0}
        maxMenuHeight={maxMenuHeight}
      />
    </div>
  );
}

// Drop-in replacement for a native <select>: parses <option> children and mimics the
// { target: { value } } event shape, so existing onChange handlers work unchanged.
// Carries the site's original className on the wrapper so width/layout classes keep applying.
export function DecodSelectNative({ value, onChange, className = '', children, ...rest }: any) {
  const options: { value: string; label: string }[] = [];
  React.Children.forEach(children, (child: any) => {
    if (!child || child.type !== 'option') return;
    const v = child.props.value ?? String(child.props.children);
    options.push({ value: String(v), label: String(child.props.children) });
  });
  return (
    <div className={`decod-native ${className}`}>
      <GlideSelect
        options={options}
        value={value}
        onChange={(v: string) => onChange?.({ target: { value: v } })}
        ariaLabel={rest['aria-label'] || 'Select'}
        showTags={false}
        accentColor="#00f3ff"
        surfaceColor="#0a0a0c"
        highlightColor="rgba(0,243,255,0.12)"
        textColor="#d4d4d8"
        size="sm"
        radius={6}
        menuWidth={200}
        glideDuration={0}
        maxMenuHeight={280}
      />
    </div>
  );
}
