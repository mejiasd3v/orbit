import type { BookingHours, BookingPage } from '@orbit/api/generated/types.gen'
import { useState } from 'react'
import { View } from 'react-native'

import { BOOKING_DAYS, hoursProblem, minutesOrNone, numberOptions, OFFICE_HOURS, toggleDay } from '../../data/bookings'
import { durationText, isTimeZone } from '../../data/calendar'
import { mailProblem } from '../../data/mail-settings'
import { useSaveBookingPage } from '../../hooks/bookings'
import { useTimeZone } from '../../hooks/calendar'
import { useFromAddresses } from '../../hooks/mail'
import { useTheme } from '../../theme'
import { IconButton, Input, LabelTip, Text } from '../../ui'
import { FormSheet } from '../chat/Sheet'
import { FieldLabel, Note, Select, Toggle } from '../settings/Shell'
import { TimeField } from '../TimeField'

const DAY_MINUTES = 1440

/** A number from a short list. */
function NumberSelect({ label, tip, value, options, text, onChange }: { label: string; tip?: string; value: number; options: readonly number[]; text: (value: number) => string; onChange: (value: number) => void }) {
  return (
    <View className="min-w-0 flex-1 gap-2">
      {tip ? <LabelTip label={label} text={tip} /> : <FieldLabel>{label}</FieldLabel>}
      <Select label={label} value={String(value)} options={numberOptions(options, value, text)} onChange={(next) => onChange(Number(next))} />
    </View>
  )
}

/** A new booking page, or with `page` a change of one (the web's `BookingPageForm`). */
export function BookingPageForm({ page, onClose }: { page?: BookingPage; onClose: () => void }) {
  const save = useSaveBookingPage()
  const addresses = useFromAddresses()
  const myZone = useTimeZone()
  const [title, setTitle] = useState(page?.title ?? '')
  const [description, setDescription] = useState(page?.description ?? '')
  const [location, setLocation] = useState(page?.location ?? '')
  const [pickedAddress, setAddress] = useState(page?.address_id)
  const [timezone, setTimezone] = useState(page?.timezone ?? myZone)
  const [hours, setHours] = useState<readonly BookingHours[]>(page?.hours ?? OFFICE_HOURS)
  const [minutes, setMinutes] = useState(page?.duration_minutes ?? 30)
  const [buffer, setBuffer] = useState(page?.buffer_minutes ?? 0)
  const [notice, setNotice] = useState(page?.notice_minutes ?? 240)
  const [horizon, setHorizon] = useState(page?.horizon_days ?? 30)
  const list = addresses.data ?? []
  // a new page starts on an address that can send
  const addressId = pickedAddress ?? (list.find((address) => address.ready === 'ready') ?? list[0])?.address_id
  const problem = hoursProblem(hours)
  const zone = timezone.trim()
  const zoneKnown = isTimeZone(zone)
  const ready = !problem && zoneKnown && title.trim() !== '' && addressId !== undefined

  const submit = () => {
    if (save.isPending || !ready) return
    const body = { title: title.trim(), description, location, address_id: addressId, timezone: zone, hours: [...hours], duration_minutes: minutes, buffer_minutes: buffer, notice_minutes: notice, horizon_days: horizon }
    save.mutate({ pageId: page?.id ?? null, body }, { onSuccess: onClose })
  }

  return (
    <FormSheet
      visible
      title={page ? 'Change booking page' : 'New booking page'}
      submitLabel={page ? 'Save' : 'Create'}
      canSubmit={ready}
      busy={save.isPending}
      onSubmit={submit}
      onClose={() => {
        if (!save.isPending) onClose()
      }}
    >
      <Input label="Title" value={title} onChangeText={setTitle} maxLength={120} autoComplete="off" placeholder="Intro call" autoFocus={!page} returnKeyType="done" />
      <Input label="Location" help="A meeting link, a phone number or a place. Guests see it once they have booked." value={location} onChangeText={setLocation} maxLength={500} autoComplete="off" autoCapitalize="none" placeholder="https://meet.example.com/ann" />
      <Input label="Description" value={description} onChangeText={setDescription} maxLength={2000} multiline />
      {list.length > 1 ? (
        <View className="gap-2">
          <LabelTip label="Send from" text="Confirmations go from this address, and the answers of guests arrive in its mailbox. Everyone who reads that mailbox can open the guest's link to cancel." />
          <Select label="Send from" value={addressId ?? ''} options={list.map((address) => ({ value: address.address_id, label: address.address }))} onChange={setAddress} />
        </View>
      ) : null}
      <View className="flex-row gap-3">
        <NumberSelect label="Duration" value={minutes} options={[15, 30, 45, 60, 90, 120]} text={durationText} onChange={setMinutes} />
        <NumberSelect label="Buffer" tip="Free time kept before and after each booking." value={buffer} options={[0, 5, 10, 15, 30, 60]} text={minutesOrNone} onChange={setBuffer} />
      </View>
      <View className="flex-row gap-3">
        <NumberSelect label="Minimum notice" tip="The shortest time between the booking and the meeting." value={notice} options={[0, 60, 240, 720, 1440, 2880]} text={minutesOrNone} onChange={setNotice} />
        <NumberSelect label="Open for the next" value={horizon} options={[7, 14, 30, 60]} text={(amount) => durationText(amount * DAY_MINUTES)} onChange={setHorizon} />
      </View>
      <Input label="Time zone" value={timezone} onChangeText={setTimezone} placeholder="Europe/Budapest" autoCapitalize="none" autoCorrect={false} autoComplete="off" error={zoneKnown ? undefined : 'Use a time zone name, such as Europe/Budapest.'} />
      <View className="gap-1">
        <LabelTip label="Weekly hours" text="Orbit hides the times of your other bookings and of the busy events in your Orbit calendar. It does not see other calendars." />
        {BOOKING_DAYS.map((name, index) => (
          <DayHours key={name} name={name} day={index + 1} hours={hours} onChange={setHours} />
        ))}
      </View>
      {problem ? <Note error>{problem}</Note> : null}
      {addresses.isSuccess && list.length === 0 ? <Note error>You have no address to send from yet.</Note> : null}
      {addresses.isError ? <Note error>{mailProblem(addresses.error, 'Your addresses could not be loaded.')}</Note> : null}
      {save.isError ? <Note error>{mailProblem(save.error, 'The booking page was not saved.')}</Note> : null}
    </FormSheet>
  )
}

/** One day of the weekly hours: a switch, and its windows (a second one leaves a break). */
function DayHours({ name, day, hours, onChange }: { name: string; day: number; hours: readonly BookingHours[]; onChange: (hours: BookingHours[]) => void }) {
  const { colors } = useTheme()
  const windows = hours.flatMap((window, index) => (window.day === day ? [{ window, index }] : []))
  const change = (index: number, part: Partial<BookingHours>) => onChange(hours.map((window, at) => (at === index ? { ...window, ...part } : window)))
  return (
    <View className="gap-1 py-1">
      <View className="min-h-9 flex-row items-center justify-between">
        <Text className="font-noto-medium text-[13px]">{name}</Text>
        <Toggle label={name} value={windows.length > 0} onChange={() => onChange(toggleDay(hours, day))} />
      </View>
      {windows.map(({ window, index }, position) => (
        <View key={index} className="flex-row items-center gap-2">
          <TimeField label={`${name}, start`} value={window.start} onChange={(start) => change(index, { start })} />
          <Text className="text-[13px] text-muted-foreground">to</Text>
          <TimeField label={`${name}, end`} value={window.end} onChange={(end) => change(index, { end })} />
          <View className="flex-1" />
          {position > 0 ? (
            <IconButton icon="close" label={`Remove hours of ${name}`} color={colors.mutedForeground} onPress={() => onChange(hours.filter((_, at) => at !== index))} />
          ) : windows.length < 4 ? (
            <IconButton icon="plus" label={`Add hours to ${name}`} color={colors.mutedForeground} onPress={() => onChange([...hours, { day, start: '18:00', end: '20:00' }])} />
          ) : null}
        </View>
      ))}
    </View>
  )
}
