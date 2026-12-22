-- Postgres: the same change as apps/server/migrations/20261222150007_calendar.sql.
--
-- Calendar: personal and shared calendars, events with people, repeats and reminders.
--
-- Times are milliseconds since the epoch; flags are 0/1.

CREATE TABLE calendars (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    -- The member a personal calendar belongs to: only they see it. NULL: a shared calendar of the workspace.
    owner_user_id TEXT,
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
    color TEXT NOT NULL CHECK (length(color) = 7),
    created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    FOREIGN KEY (workspace_id, owner_user_id) REFERENCES memberships(workspace_id, user_id) ON DELETE CASCADE
);

-- One personal calendar for each member.
CREATE UNIQUE INDEX calendars_owner ON calendars (workspace_id, owner_user_id) WHERE owner_user_id IS NOT NULL;
CREATE INDEX calendars_workspace ON calendars (workspace_id);

CREATE TABLE calendar_events (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
    description TEXT NOT NULL DEFAULT '',
    location TEXT NOT NULL DEFAULT '',
    -- 1: starts_at and ends_at are UTC midnights of days (the end is not included).
    all_day BIGINT NOT NULL DEFAULT 0 CHECK (all_day IN (0, 1)),
    -- Of the first occurrence, for an event that repeats.
    starts_at BIGINT NOT NULL,
    ends_at BIGINT NOT NULL,
    -- An event that repeats keeps its local time in this zone.
    timezone TEXT NOT NULL,
    repeat_every TEXT CHECK (repeat_every IS NULL OR repeat_every IN ('day', 'week', 'month', 'year')),
    repeat_interval BIGINT NOT NULL DEFAULT 1 CHECK (repeat_interval BETWEEN 1 AND 99),
    -- For `week`: the weekdays, 1 (Monday) to 7 (JSON).
    repeat_days TEXT NOT NULL DEFAULT '[]' CHECK (orbit_json_valid(repeat_days)),
    -- The last day that may have an occurrence (YYYY-MM-DD, in the event's zone); NULL: no end.
    repeat_until TEXT,
    -- After this time the event has no occurrence; NULL: it repeats without an end.
    last_ends_at BIGINT,
    -- Minutes before the start; negative: after midnight of an all-day event.
    reminder_minutes BIGINT CHECK (reminder_minutes IS NULL OR reminder_minutes BETWEEN -1440 AND 40320),
    -- When the next reminder is due; NULL: none.
    remind_at BIGINT,
    version BIGINT NOT NULL DEFAULT 0 CHECK (version >= 0),
    created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    CHECK (ends_at > starts_at)
);

CREATE INDEX calendar_events_range ON calendar_events (workspace_id, starts_at);
CREATE INDEX calendar_events_calendar ON calendar_events (calendar_id);
CREATE INDEX calendar_events_remind ON calendar_events (remind_at) WHERE remind_at IS NOT NULL;

-- Days an event that repeats leaves out: an occurrence that was deleted, or changed into an event of its own.
CREATE TABLE calendar_event_skips (
    event_id TEXT NOT NULL REFERENCES calendar_events(id) ON DELETE CASCADE,
    day TEXT NOT NULL CHECK (length(day) = 10),
    PRIMARY KEY (event_id, day)
);

CREATE TABLE calendar_event_people (
    event_id TEXT NOT NULL REFERENCES calendar_events(id) ON DELETE CASCADE,
    workspace_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    response TEXT NOT NULL DEFAULT 'pending' CHECK (response IN ('pending', 'accepted', 'declined')),
    PRIMARY KEY (event_id, user_id),
    FOREIGN KEY (workspace_id, user_id) REFERENCES memberships(workspace_id, user_id) ON DELETE CASCADE
);

CREATE INDEX calendar_event_people_user ON calendar_event_people (workspace_id, user_id);

-- Invitations and reminders in the inbox; push for them can be turned off with one setting.
ALTER TABLE notification_prefs ADD COLUMN calendar BIGINT NOT NULL DEFAULT 1 CHECK (calendar IN (0, 1));

ALTER TABLE notifications ADD COLUMN event_id TEXT REFERENCES calendar_events(id) ON DELETE CASCADE;
ALTER TABLE notifications ADD COLUMN event_starts_at BIGINT;
CREATE INDEX notifications_event ON notifications (event_id) WHERE event_id IS NOT NULL;

ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications DROP CONSTRAINT notifications_scope_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check
    CHECK (kind IN ('task_assigned', 'comment_mentioned', 'description_mentioned',
                    'page_comment_mentioned', 'page_mentioned', 'chat_mentioned',
                    'import_finished', 'chat_reported', 'github_review_requested',
                    'github_review', 'github_merged', 'event_invited', 'event_reminder'));
ALTER TABLE notifications ADD CONSTRAINT notifications_scope_check
    CHECK (
        (kind IN ('task_assigned', 'comment_mentioned', 'description_mentioned')
            AND task_id IS NOT NULL
            AND page_id IS NULL AND page_thread_id IS NULL AND page_comment_id IS NULL
            AND page_block_id IS NULL)
        OR (kind = 'page_comment_mentioned'
            AND task_id IS NULL AND comment_id IS NULL
            AND page_id IS NOT NULL AND page_thread_id IS NOT NULL AND page_comment_id IS NOT NULL
            AND page_block_id IS NULL)
        OR (kind = 'page_mentioned'
            AND task_id IS NULL AND comment_id IS NULL
            AND page_id IS NOT NULL AND page_thread_id IS NULL AND page_comment_id IS NULL)
        OR (kind IN ('chat_mentioned', 'import_finished', 'chat_reported', 'github_review_requested',
                     'github_review', 'github_merged', 'event_invited', 'event_reminder')
            AND task_id IS NULL AND comment_id IS NULL
            AND page_id IS NULL AND page_thread_id IS NULL AND page_comment_id IS NULL
            AND page_block_id IS NULL)
    );
ALTER TABLE notifications ADD CONSTRAINT notifications_event_check
    CHECK (((kind LIKE 'event_%') = (event_id IS NOT NULL)) AND ((event_id IS NULL) = (event_starts_at IS NULL)));
