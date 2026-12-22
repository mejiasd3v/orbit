import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker'
import { Platform, Pressable } from 'react-native'

import { useTheme } from '../theme'
import { Text } from '../ui'

const clockDate = (value: string) => {
  const [hours, minutes] = value.split(':').map(Number)
  return new Date(2000, 0, 1, hours || 0, minutes || 0)
}
const clockValue = (at: Date) => `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`

/** A time of the day (`HH:MM`): the system's compact time picker on iOS, its time dialog on Android. */
export function TimeField({ value, label, onChange }: { value: string; label: string; onChange: (value: string) => void }) {
  const { colors, scheme } = useTheme()
  if (Platform.OS === 'ios') {
    return <DateTimePicker accessibilityLabel={label} value={clockDate(value)} mode="time" display="compact" themeVariant={scheme} accentColor={colors.primary} onValueChange={(_event, at) => onChange(clockValue(at))} />
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value}`}
      onPress={() => DateTimePickerAndroid.open({ value: clockDate(value), mode: 'time', is24Hour: true, onValueChange: (_event, at) => onChange(clockValue(at)) })}
      className="h-8 justify-center rounded-lg border border-input px-2.5 dark:bg-input/30 active:bg-input/50"
    >
      <Text className="text-[14px] tabular-nums">{value}</Text>
    </Pressable>
  )
}
