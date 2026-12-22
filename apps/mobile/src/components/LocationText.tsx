import { isSafeLinkHref } from '@orbit/editor/links'
import { Linking } from 'react-native'

import { Text } from '../ui'

/** The location of an event or a booking: a link when it is a web address, else its text; nothing without one. */
export function LocationText({ location }: { location: string }) {
  if (!location) return null
  if (!/^https?:\/\/\S+$/.test(location) || !isSafeLinkHref(location)) {
    return (
      <Text selectable className="text-[14px] leading-[20px]">
        {location}
      </Text>
    )
  }
  return (
    // the system browser, not the in-app one: a meeting link opens the app of its service
    <Text accessibilityRole="link" onPress={() => void Linking.openURL(location).catch(() => undefined)} className="text-[14px] leading-[20px] text-primary underline">
      {location}
    </Text>
  )
}
