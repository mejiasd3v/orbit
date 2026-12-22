-- Postgres: the same change as apps/server/migrations/20261222152620_mail_booking.sql.
--
-- Mail, booking pages: a member shares a link, a guest picks a free time, and the confirmation goes from the
-- member's mail address with a calendar invitation.
--
-- * Times are milliseconds since the epoch; flags are 0/1 BIGINT.
-- * A guest has no account. Their link to cancel is a token, stored as a SHA-256 hash (hex).

CREATE TABLE mail_booking_pages (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    -- The host.
    membership_id TEXT NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
    -- The address the confirmations go from.
    address_id TEXT NOT NULL REFERENCES mail_addresses(id) ON DELETE CASCADE,
    -- The last part of the public URL. It ends in random characters, so nobody can guess or reserve one.
    slug TEXT NOT NULL UNIQUE CHECK (length(slug) BETWEEN 8 AND 80),
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
    description TEXT NOT NULL DEFAULT '',
    -- A meeting link, a phone number or a place; the guest sees it once the time is booked.
    location TEXT NOT NULL DEFAULT '',
    timezone TEXT NOT NULL,
    -- The weekly hours (JSON): [{"day": 1 (Monday) to 7, "start": "09:00", "end": "17:00"}].
    hours TEXT NOT NULL CHECK (orbit_json_valid(hours)),
    duration_minutes BIGINT NOT NULL CHECK (duration_minutes BETWEEN 5 AND 480),
    -- Free time kept before and after each booking.
    buffer_minutes BIGINT NOT NULL CHECK (buffer_minutes BETWEEN 0 AND 240),
    -- The shortest time between the booking and the meeting.
    notice_minutes BIGINT NOT NULL CHECK (notice_minutes BETWEEN 0 AND 20160),
    -- How many days ahead a guest can book.
    horizon_days BIGINT NOT NULL CHECK (horizon_days BETWEEN 1 AND 60),
    active BIGINT NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL
);

CREATE INDEX mail_booking_pages_member ON mail_booking_pages (membership_id);
CREATE INDEX mail_booking_pages_workspace ON mail_booking_pages (workspace_id);
CREATE INDEX mail_booking_pages_address ON mail_booking_pages (address_id);

CREATE TABLE mail_bookings (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    membership_id TEXT NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
    -- NULL once the page is deleted: the booking stays.
    page_id TEXT REFERENCES mail_booking_pages(id) ON DELETE SET NULL,
    address_id TEXT REFERENCES mail_addresses(id) ON DELETE SET NULL,
    -- The confirmation, whose thread a cancellation goes to.
    outbound_id TEXT REFERENCES mail_outbound(id) ON DELETE SET NULL,
    -- As the page had them when the guest booked.
    title TEXT NOT NULL,
    location TEXT NOT NULL,
    starts_at BIGINT NOT NULL,
    ends_at BIGINT NOT NULL,
    guest_name TEXT NOT NULL CHECK (length(guest_name) BETWEEN 1 AND 80),
    guest_email TEXT NOT NULL CHECK (length(guest_email) BETWEEN 3 AND 320),
    guest_timezone TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('confirmed', 'cancelled')),
    cancelled_by TEXT CHECK (cancelled_by IS NULL OR cancelled_by IN ('host', 'guest')),
    cancel_reason TEXT NOT NULL DEFAULT '',
    -- NULL until the confirmation, which has the link, is sent.
    token_sha256 TEXT UNIQUE CHECK (length(token_sha256) = 64),
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    CHECK (ends_at > starts_at)
);

CREATE INDEX mail_bookings_member ON mail_bookings (membership_id, starts_at);
CREATE INDEX mail_bookings_workspace ON mail_bookings (workspace_id);
CREATE INDEX mail_bookings_page ON mail_bookings (page_id) WHERE page_id IS NOT NULL;
CREATE INDEX mail_bookings_address ON mail_bookings (address_id) WHERE address_id IS NOT NULL;
CREATE INDEX mail_bookings_outbound ON mail_bookings (outbound_id) WHERE outbound_id IS NOT NULL;

-- 1: the time is taken for the people of the event, so their booking pages do not offer it.
ALTER TABLE calendar_events ADD COLUMN busy BIGINT NOT NULL DEFAULT 1 CHECK (busy IN (0, 1));
UPDATE calendar_events SET busy = 0 WHERE all_day = 1;
