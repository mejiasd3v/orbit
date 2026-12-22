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
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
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
    all_day INTEGER NOT NULL DEFAULT 0 CHECK (all_day IN (0, 1)),
    -- Of the first occurrence, for an event that repeats.
    starts_at INTEGER NOT NULL,
    ends_at INTEGER NOT NULL,
    -- An event that repeats keeps its local time in this zone.
    timezone TEXT NOT NULL,
    repeat_every TEXT CHECK (repeat_every IS NULL OR repeat_every IN ('day', 'week', 'month', 'year')),
    repeat_interval INTEGER NOT NULL DEFAULT 1 CHECK (repeat_interval BETWEEN 1 AND 99),
    -- For `week`: the weekdays, 1 (Monday) to 7 (JSON).
    repeat_days TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(repeat_days)),
    -- The last day that may have an occurrence (YYYY-MM-DD, in the event's zone); NULL: no end.
    repeat_until TEXT,
    -- After this time the event has no occurrence; NULL: it repeats without an end.
    last_ends_at INTEGER,
    -- Minutes before the start; negative: after midnight of an all-day event.
    reminder_minutes INTEGER CHECK (reminder_minutes IS NULL OR reminder_minutes BETWEEN -1440 AND 40320),
    -- When the next reminder is due; NULL: none.
    remind_at INTEGER,
    version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
    created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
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
ALTER TABLE notification_prefs ADD COLUMN calendar INTEGER NOT NULL DEFAULT 1 CHECK (calendar IN (0, 1));

-- The kind CHECK changes, so the table is rebuilt as in 0082 (from its last shape,
-- 20261119105541_github_pull_review).
PRAGMA defer_foreign_keys = ON;

CREATE TABLE notifications_backup AS SELECT * FROM notifications;
DROP TABLE notifications;

CREATE TABLE notifications (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    recipient_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    actor_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    kind TEXT NOT NULL
        CHECK (kind IN ('task_assigned', 'comment_mentioned', 'description_mentioned',
                        'page_comment_mentioned', 'page_mentioned', 'chat_mentioned',
                        'import_finished', 'chat_reported', 'github_review_requested',
                        'github_review', 'github_merged', 'event_invited', 'event_reminder')),
    task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
    comment_id TEXT REFERENCES task_comments(id) ON DELETE CASCADE,
    page_id TEXT REFERENCES pages(id) ON DELETE CASCADE,
    page_thread_id TEXT REFERENCES page_threads(id) ON DELETE CASCADE,
    page_comment_id TEXT REFERENCES page_comments(id) ON DELETE CASCADE,
    page_block_id TEXT CHECK (page_block_id IS NULL OR length(page_block_id) BETWEEN 1 AND 64),
    chat_conversation_id TEXT REFERENCES chat_conversations(id) ON DELETE CASCADE,
    chat_message_id TEXT REFERENCES chat_messages(id) ON DELETE CASCADE,
    dedupe_key TEXT NOT NULL UNIQUE,
    read_at INTEGER,
    created_at INTEGER NOT NULL,
    pushed_at INTEGER,
    import_source TEXT CHECK (import_source IN ('asana', 'linear', 'trello', 'notion', 'obsidian')),
    import_id TEXT,
    import_status TEXT CHECK (import_status IN ('completed', 'failed')),
    chat_report_id TEXT REFERENCES chat_message_reports(id) ON DELETE CASCADE,
    -- GitHub pull request notices: the repository (`owner/repo`), the number, who acted on GitHub (their login:
    -- they may have no Orbit account), the review's result and the comment to open.
    github_repository TEXT,
    github_pull_number INTEGER,
    github_actor_login TEXT,
    github_review_state TEXT CHECK (github_review_state IN ('approved', 'changes_requested', 'commented')),
    github_comment_id INTEGER,
    -- Calendar notices: the event, and the start of the occurrence they are about.
    event_id TEXT REFERENCES calendar_events(id) ON DELETE CASCADE,
    event_starts_at INTEGER,
    CHECK ((kind LIKE 'event_%') = (event_id IS NOT NULL)),
    CHECK ((event_id IS NULL) = (event_starts_at IS NULL)),
    CHECK ((kind LIKE 'github_%') = (github_repository IS NOT NULL)),
    CHECK ((github_repository IS NULL) = (github_pull_number IS NULL)),
    CHECK ((github_repository IS NULL) = (github_actor_login IS NULL)),
    CHECK ((kind = 'github_review') = (github_review_state IS NOT NULL)),
    CHECK ((kind = 'chat_reported') = (chat_report_id IS NOT NULL)),
    CHECK ((kind = 'chat_mentioned') = (chat_conversation_id IS NOT NULL)),
    CHECK ((kind = 'import_finished') = (import_id IS NOT NULL)),
    CHECK ((import_id IS NULL) = (import_source IS NULL) AND (import_id IS NULL) = (import_status IS NULL)),
    CHECK ((chat_conversation_id IS NULL) = (chat_message_id IS NULL)),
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
    )
);

INSERT INTO notifications (id, workspace_id, recipient_user_id, actor_user_id, kind, task_id,
                           comment_id, page_id, page_thread_id, page_comment_id, page_block_id,
                           chat_conversation_id, chat_message_id, dedupe_key, read_at, created_at,
                           pushed_at, import_source, import_id, import_status, chat_report_id, github_repository,
                           github_pull_number, github_actor_login, github_review_state, github_comment_id)
SELECT id, workspace_id, recipient_user_id, actor_user_id, kind, task_id,
       comment_id, page_id, page_thread_id, page_comment_id, page_block_id,
       chat_conversation_id, chat_message_id, dedupe_key, read_at, created_at, pushed_at,
       import_source, import_id, import_status, chat_report_id, github_repository, github_pull_number,
       github_actor_login, github_review_state, github_comment_id
FROM notifications_backup;

DROP TABLE notifications_backup;

CREATE INDEX notifications_inbox ON notifications (
    workspace_id,
    recipient_user_id,
    created_at,
    id
);
CREATE INDEX notifications_task ON notifications (task_id);
CREATE INDEX notifications_comment ON notifications (comment_id);
CREATE INDEX notifications_page ON notifications (page_id);
CREATE INDEX notifications_page_thread ON notifications (page_thread_id);
CREATE INDEX notifications_page_comment ON notifications (page_comment_id);
CREATE INDEX notifications_recipient ON notifications (recipient_user_id);
CREATE INDEX notifications_actor ON notifications (actor_user_id);
CREATE INDEX notifications_chat_message ON notifications (chat_message_id);
-- Reading a conversation marks its unread mention notifications as read.
CREATE INDEX notifications_chat_unread ON notifications (chat_conversation_id, recipient_user_id)
    WHERE read_at IS NULL AND chat_conversation_id IS NOT NULL;
-- The 10-minute dedupe looks up the recipient's latest page mention of a page.
CREATE INDEX notifications_page_mentions ON notifications (page_id, recipient_user_id, created_at)
    WHERE kind = 'page_mentioned';

CREATE INDEX notifications_unpushed ON notifications (id) WHERE pushed_at IS NULL;
CREATE INDEX notifications_chat_report ON notifications (chat_report_id);
CREATE INDEX notifications_event ON notifications (event_id) WHERE event_id IS NOT NULL;

CREATE TRIGGER notifications_validate_scope_insert
BEFORE INSERT ON notifications
WHEN NOT EXISTS (
    SELECT 1 FROM memberships
    WHERE memberships.workspace_id = NEW.workspace_id
      AND memberships.user_id = NEW.recipient_user_id
) OR (
    NEW.task_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM tasks
        WHERE tasks.id = NEW.task_id AND tasks.workspace_id = NEW.workspace_id
    )
) OR (
    NEW.comment_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM task_comments
        WHERE task_comments.id = NEW.comment_id
          AND task_comments.task_id = NEW.task_id
          AND task_comments.workspace_id = NEW.workspace_id
    )
) OR (
    NEW.page_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM pages
        WHERE pages.id = NEW.page_id
          AND pages.workspace_id = NEW.workspace_id
          AND (pages.owner_id IS NULL OR pages.owner_id = NEW.recipient_user_id)
    )
) OR (
    NEW.chat_message_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM chat_messages
        JOIN chat_conversations ON chat_conversations.id = chat_messages.conversation_id
        WHERE chat_messages.id = NEW.chat_message_id
          AND chat_messages.conversation_id = NEW.chat_conversation_id
          AND chat_conversations.workspace_id = NEW.workspace_id
    )
) OR (
    NEW.page_comment_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM page_comments
        WHERE page_comments.id = NEW.page_comment_id
          AND page_comments.thread_id = NEW.page_thread_id
          AND page_comments.page_id = NEW.page_id
          AND page_comments.workspace_id = NEW.workspace_id
    )
)
BEGIN
    SELECT RAISE(ABORT, 'notification must belong to the workspace task, a page the recipient can see or a chat message');
END;
