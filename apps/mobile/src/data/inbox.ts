import { localDay } from '@orbit/database/dates'

import { memberTimeZone, startText } from './calendar'
import type { NotificationRecord } from './orbit'
import { pullRoute } from './pull-route'

const IMPORT_NAMES: Record<string, string> = { asana: 'Asana', linear: 'Linear', trello: 'Trello', notion: 'Notion', obsidian: 'Obsidian' }

/** Where a notification leads in the app: its conversation, page, task, import, event or the chat reports, as on the web.
 *  `timeZone` is the reader's: the day of an event with a time depends on it. */
export function notificationTarget(notification: NotificationRecord, timeZone = memberTimeZone(null)): string | null {
  if (notification.kind.startsWith('github_')) {
    const [owner, repo] = (notification.github_repository ?? '').split('/')
    return owner && repo && notification.github_pull_number ? pullRoute({ owner, repo, number: notification.github_pull_number }) : null
  }
  if (notification.kind === 'import_finished') {
    const source = notification.import_source ?? ''
    return IMPORT_NAMES[source] && notification.import_id ? `/settings/import/${source}/${notification.import_id}` : null
  }
  if (notification.kind === 'chat_mentioned' && notification.chat_conversation_id) return `/chat/${notification.chat_conversation_id}`
  if (notification.kind === 'chat_reported') return '/settings/reports'
  if (notification.event_id) {
    const { event_id: id, event_starts_at: startsAt, event_all_day: allDay } = notification
    return `/calendar?event=${id}${startsAt ? `&date=${localDay(Date.parse(startsAt), allDay ? 'UTC' : timeZone)}` : ''}`
  }
  if (notification.page_id) return `/docs/${notification.page_id}`
  return notification.task_id ? `/tasks/${notification.task_id}` : null
}

/** The second line of a notice (the web's `notificationLine`): the Orbit actor and the body, except for imports and event
 *  reminders (the user's own) and GitHub notices (their title names the GitHub account, which may have no Orbit account). */
export function notificationLine(notification: NotificationRecord, body: string, actorName: string | undefined): string {
  if (!actorName || notification.import_id || notification.kind === 'event_reminder' || notification.kind.startsWith('github_')) return body
  return `${actorName} · ${body}`
}

/** The current status of a task notification's task (the web's `notificationTaskStatus`); `done` when the task is
 *  completed, cancelled or a duplicate. */
export function notificationTaskStatus(notification: NotificationRecord) {
  const { task_status_name: name, task_status_color: color, task_status_category: category } = notification
  if (!name || !color || !category) return undefined
  return { name, color, category, done: category === 'completed' || category === 'cancelled' || category === 'duplicate' }
}

/** The Activity "Mentions" tab. */
export const isMention = (notification: NotificationRecord) =>
  ['comment_mentioned', 'description_mentioned', 'page_comment_mentioned', 'page_mentioned', 'chat_mentioned'].includes(notification.kind)

/** The web inbox's wording (`notificationCopy` in `features/inbox/api.ts`), with event times in `timeZone`. `locale` is for tests. */
export function notificationCopy(notification: NotificationRecord, pageTitle: string | undefined, actorName: string | undefined, timeZone = memberTimeZone(null), locale?: string): { title: string; body: string } {
  const actor = actorName ?? 'Someone'
  const page = pageTitle === undefined ? 'a page' : `“${pageTitle.trim() || 'Untitled'}”`
  if (notification.kind.startsWith('github_')) {
    // the GitHub login: who acted may have no Orbit account
    const who = notification.github_actor_login ?? 'Someone'
    const body = `${notification.github_repository ?? ''}#${notification.github_pull_number ?? ''}`
    if (notification.kind === 'github_review_requested') return { title: `${who} asked for your review`, body }
    if (notification.kind === 'github_merged') return { title: `${who} merged your pull request`, body }
    if (notification.github_review_state === 'approved') return { title: `${who} approved your pull request`, body }
    if (notification.github_review_state === 'changes_requested') return { title: `${who} requested changes`, body }
    return { title: `${who} commented on your pull request`, body }
  }
  switch (notification.kind) {
    case 'import_finished': {
      const name = IMPORT_NAMES[notification.import_source ?? ''] ?? 'An'
      return notification.import_status === 'failed'
        ? { title: `${name} import failed`, body: 'Open the import to see what happened.' }
        : { title: `${name} import complete`, body: 'Open the import to see what was imported.' }
    }
    case 'event_invited':
    case 'event_reminder': {
      const title = notification.event_title ?? 'an event'
      const when = startText(notification.event_starts_at ?? notification.created_at, notification.event_all_day === true, timeZone, locale)
      return notification.kind === 'event_reminder' ? { title, body: `Starts ${when}` } : { title: `${actor} invited you to an event`, body: `${title}, ${when}` }
    }
    case 'chat_mentioned':
      return { title: `${actor} mentioned you in chat`, body: 'Open the conversation to see the message.' }
    case 'chat_reported':
      return { title: `${actor} reported a chat message`, body: 'Open the reports to see the message.' }
    case 'page_mentioned':
      return { title: `${actor} mentioned you in ${page}`, body: 'Open the page to see where.' }
    case 'page_comment_mentioned':
      return { title: 'You were mentioned in a comment', body: `Someone mentioned you in a comment on ${page}.` }
    case 'comment_mentioned':
      return { title: 'You were mentioned', body: 'Someone mentioned you in a task comment.' }
    case 'description_mentioned':
      return { title: 'You were mentioned', body: 'Someone mentioned you in a task description.' }
    default:
      return { title: 'You were assigned a task', body: 'A task was assigned to you.' }
  }
}
