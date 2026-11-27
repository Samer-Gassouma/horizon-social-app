-- 002: indexes for the hot paths (feed, messages, members, connections) and people search.

-- feed: "my posts + my connections' posts", newest first, keyset pagination on (created_at, id)
CREATE INDEX posts_author_feed_idx ON posts (author_id, created_at DESC, id DESC) WHERE space_id IS NULL;
-- posts inside a community / group
CREATE INDEX posts_space_idx ON posts (space_type, space_id, created_at DESC, id DESC) WHERE space_id IS NOT NULL;
CREATE INDEX posts_shared_idx ON posts (shared_from) WHERE shared_from IS NOT NULL;

CREATE INDEX post_comments_post_idx ON post_comments (post_id, created_at, id);
CREATE INDEX post_likes_user_idx ON post_likes (user_id);

-- messages: one conversation = one (low id, high id) pair, read by id
CREATE INDEX messages_pair_idx ON messages (LEAST(from_id, to_id), GREATEST(from_id, to_id), id DESC);
CREATE INDEX messages_unread_idx ON messages (to_id, from_id) WHERE read_at IS NULL;

-- connections are stored once as (a < b): look-ups by b need their own index
CREATE INDEX connections_b_idx ON connections (b);
CREATE INDEX invites_to_idx ON invites (to_id);

-- "which communities / groups am I in"
CREATE INDEX community_members_user_idx ON community_members (user_id);
CREATE INDEX user_group_members_user_idx ON user_group_members (user_id);
CREATE INDEX user_groups_owner_idx ON user_groups (owner_id);

-- people search (full text, prefix matching)
CREATE INDEX users_search_idx ON users USING GIN (search);
CREATE INDEX users_role_idx ON users (role);
