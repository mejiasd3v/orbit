import { createElement } from 'react'

import { fonts, useTheme } from '../theme'

/** The browser's time field: the system picker has no web version (the web preview of the app). */
export function TimeField({ value, label, onChange }: { value: string; label: string; onChange: (value: string) => void }) {
  const { colors, scheme } = useTheme()
  return createElement('input', {
    type: 'time',
    'aria-label': label,
    value,
    onChange: (event: { target: { value: string } }) => onChange(event.target.value),
    style: { padding: '4px 10px', borderRadius: 10, border: `1px solid ${colors.input}`, background: 'transparent', color: colors.foreground, colorScheme: scheme, fontSize: 16, fontFamily: fonts.regular },
  })
}
