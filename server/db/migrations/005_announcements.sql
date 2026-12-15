-- Announcements: teachers, staff and admins can publish a post to the whole campus feed.
ALTER TABLE posts ADD COLUMN IF NOT EXISTS announcement BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS posts_announcement_idx ON posts (created_at DESC) WHERE announcement;
