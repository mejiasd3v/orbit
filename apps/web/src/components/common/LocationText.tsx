import { isSafeLinkHref } from '@orbit/editor/links'

/** The location of an event or a booking: a link when it is a web address, else its text; nothing without one. */
export function LocationText({ location }: { location: string }) {
  if (!location) return null
  if (!/^https?:\/\/\S+$/.test(location) || !isSafeLinkHref(location)) return <span className="break-words">{location}</span>
  return <a href={location} target="_blank" rel="noreferrer" className="break-all text-primary underline underline-offset-2">{location}</a>
}
