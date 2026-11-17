-- 001_init.sql
-- Consolidated fresh-install baseline for the current Nova MCP model.
--
-- This is deliberately the only migration. Historical 002-011 files were
-- removed; there is no upgrade path from the old migration chain. Apply this
-- file to an empty database only.
--
-- users: one row per NJU principal (unique lower(username)).
-- agents: persistent per-user Agent identity (users 1:n agents).
-- agent_sessions: per-connection MCP state (agents 1:n agent_sessions).

SET check_function_bodies = false;


--
-- Name: nova; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA IF NOT EXISTS nova;


--
-- Name: SCHEMA nova; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON SCHEMA nova IS 'NJU unified-auth state owned by the application role. Public access must remain revoked.';


--
-- Name: people; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA IF NOT EXISTS people;


--
-- Name: SCHEMA people; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON SCHEMA people IS 'People-domain data. Access must be through the security-barrier self views, never base tables.';


--
-- Name: ensure_principal(uuid); Type: FUNCTION; Schema: people; Owner: -
--

CREATE FUNCTION people.ensure_principal(p_person_id uuid) RETURNS name
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'people'
    AS $$
declare
  v_role name;
  v_existing name;
  v_status text;
begin
  -- Serialize first-login provisioning for this person without requiring
  -- UPDATE on people.person. The advisory lock is transaction-scoped.
  perform pg_catalog.pg_advisory_xact_lock(hashtextextended(p_person_id::text, 0));

  select status into v_status
  from people.person
  where person_id = p_person_id;

  if not found then
    raise exception 'people.person % does not exist', p_person_id using errcode = 'P0002';
  end if;
  if v_status <> 'active' then
    raise exception 'people.person % is disabled', p_person_id using errcode = '42501';
  end if;

  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'app_user')
     or not exists (select 1 from pg_catalog.pg_roles where rolname = 'nova_gateway') then
    return null;
  end if;

  select role_name into v_existing
  from people.db_principal
  where person_id = p_person_id;

  if found then
    v_role := v_existing;
  else
    v_role := ('u_' || replace(p_person_id::text, '-', ''))::name;
  end if;

  if not exists (select 1 from pg_catalog.pg_roles where rolname = v_role) then
    execute format('create role %I nologin', v_role);
  end if;

  execute format('grant app_user to %I', v_role);
  execute format('grant %I to nova_gateway', v_role);

  insert into people.db_principal (role_name, person_id, enabled)
  values (v_role, p_person_id, true)
  on conflict (person_id) do update
    set enabled = true,
        updated_at = now();

  return v_role;
end;
$$;


--
-- Name: principal_for_person(uuid); Type: FUNCTION; Schema: people; Owner: -
--

CREATE FUNCTION people.principal_for_person(p_person_id uuid) RETURNS name
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'people'
    AS $_$
  select dp.role_name
  from people.db_principal dp
  join people.person p on p.person_id = dp.person_id
  where dp.person_id = p_person_id
    and dp.enabled
    and p.status = 'active'
    and dp.role_name::text ~ '^u_[0-9a-f]{32}$'
$_$;


--
-- Name: FUNCTION principal_for_person(p_person_id uuid); Type: COMMENT; Schema: people; Owner: -
--

COMMENT ON FUNCTION people.principal_for_person(p_person_id uuid) IS 'Returns the opaque child role only when the person is active and the principal is enabled. It never provisions or re-enables a role.';


--
-- Name: record_identity(uuid, jsonb); Type: FUNCTION; Schema: people; Owner: -
--

CREATE FUNCTION people.record_identity(p_person_id uuid, p_identity jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'people'
    AS $$
begin
  if p_identity is null or jsonb_typeof(p_identity) <> 'object' then
    return;
  end if;
  if not exists (select 1 from people.person where person_id = p_person_id) then
    return;
  end if;

  delete from people.person_identity where person_id = p_person_id;
  insert into people.person_identity (person_id, kind, value)
  select p_person_id, left(key, 100), left(value, 2000)
  from jsonb_each_text(p_identity)
  where btrim(key) <> '' and btrim(value) <> '';

  insert into people.person_profile (person_id, display_name, department, updated_at)
  values (
    p_person_id,
    null,
    nullif(left(coalesce(
      p_identity ->> 'dept',
      p_identity ->> 'department',
      p_identity ->> '院系',
      ''
    ), 200), ''),
    now()
  )
  on conflict (person_id) do update
    set department = coalesce(excluded.department, people.person_profile.department),
        updated_at = now();

  insert into people.person_contact (person_id, email, phone, updated_at)
  values (
    p_person_id,
    nullif(left(coalesce(p_identity ->> 'email', p_identity ->> 'mail', ''), 320), ''),
    nullif(left(coalesce(
      p_identity ->> 'phone',
      p_identity ->> 'mobile',
      p_identity ->> 'telephone',
      ''
    ), 64), ''),
    now()
  )
  on conflict (person_id) do update
    set email = coalesce(excluded.email, people.person_contact.email),
        phone = coalesce(excluded.phone, people.person_contact.phone),
        updated_at = now();
end;
$$;


--
-- Name: sync_person_from_user(); Type: FUNCTION; Schema: people; Owner: -
--

CREATE FUNCTION people.sync_person_from_user() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'people'
    AS $$
begin
  insert into people.person (person_id, username, status)
  values (new.id, new.username, new.status)
  on conflict (person_id) do update
    set username = excluded.username,
        status = excluded.status,
        updated_at = now();

  insert into people.person_profile (person_id, display_name)
  values (new.id, new.display_name)
  on conflict (person_id) do update
    set display_name = coalesce(excluded.display_name, people.person_profile.display_name),
        updated_at = now();

  return new;
end;
$$;




--
-- Name: agent_login_requests; Type: TABLE; Schema: nova; Owner: -
--

CREATE TABLE nova.agent_login_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    state_hash bytea NOT NULL,
    agent_session_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    consumed_at timestamp with time zone,
    ip_hash text,
    user_agent text,
    CONSTRAINT agent_login_requests_ip_hash_length CHECK (((ip_hash IS NULL) OR (char_length(ip_hash) <= 128))),
    CONSTRAINT agent_login_requests_user_agent_length CHECK (((user_agent IS NULL) OR (char_length(user_agent) <= 1000)))
);


--
-- Name: TABLE agent_login_requests; Type: COMMENT; Schema: nova; Owner: -
--

COMMENT ON TABLE nova.agent_login_requests IS 'Short-lived, one-time browser login state bound to one agent_sessions row. Only the keyed state hash is stored.';


--
-- Name: agent_sessions; Type: TABLE; Schema: nova; Owner: -
--

CREATE TABLE nova.agent_sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    session_hash bytea NOT NULL,
    user_id uuid,
    agent_id uuid,
    client_name text,
    client_version text,
    user_agent text,
    ip_hash text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    logged_out_at timestamp with time zone,
    revoked_at timestamp with time zone,
    CONSTRAINT agent_sessions_client_name_length CHECK (((client_name IS NULL) OR (char_length(client_name) <= 200))),
    CONSTRAINT agent_sessions_client_version_length CHECK (((client_version IS NULL) OR (char_length(client_version) <= 200))),
    CONSTRAINT agent_sessions_ip_hash_length CHECK (((ip_hash IS NULL) OR (char_length(ip_hash) <= 128))),
    CONSTRAINT agent_sessions_user_agent_length CHECK (((user_agent IS NULL) OR (char_length(user_agent) <= 1000)))
);


--
-- Name: TABLE agent_sessions; Type: COMMENT; Schema: nova; Owner: -
--

COMMENT ON TABLE nova.agent_sessions IS 'One MCP transport connection. agent_id points at the persistent nova.agents row; the raw Mcp-Session-Id is never stored and user_id is set only after browser CAS login.';


--
-- Name: events; Type: TABLE; Schema: nova; Owner: -
--

CREATE TABLE nova.events (
    id bigint NOT NULL,
    session_id uuid,
    event_type text NOT NULL,
    actor text DEFAULT 'mcp'::text NOT NULL,
    detail jsonb DEFAULT '{}'::jsonb NOT NULL,
    occurred_at timestamp with time zone DEFAULT now() NOT NULL,
    user_id uuid,
    agent_id uuid,
    outcome text DEFAULT 'ok'::text NOT NULL,
    ip_hash text,
    user_agent text,
    agent_session_id uuid
);


--
-- Name: events_id_seq; Type: SEQUENCE; Schema: nova; Owner: -
--

ALTER TABLE nova.events ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME nova.events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: nju_sessions; Type: TABLE; Schema: nova; Owner: -
--

CREATE TABLE nova.nju_sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    castgc_sealed text,
    castgc_fingerprint text NOT NULL,
    source text NOT NULL,
    status text NOT NULL,
    cookie_expires_at timestamp with time zone,
    issued_at timestamp with time zone DEFAULT now() NOT NULL,
    last_verified_at timestamp with time zone,
    last_used_at timestamp with time zone,
    last_error_code text,
    last_error_message text,
    next_check_at timestamp with time zone,
    failure_count integer DEFAULT 0 NOT NULL,
    backoff_until timestamp with time zone,
    lease_owner text,
    lease_until timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT nju_sessions_failure_count_non_negative CHECK ((failure_count >= 0)),
    CONSTRAINT nju_sessions_fingerprint_not_blank CHECK ((btrim(castgc_fingerprint) <> ''::text)),
    CONSTRAINT nju_sessions_source_check CHECK ((source = ANY (ARRAY['password'::text, 'castgc'::text]))),
    CONSTRAINT nju_sessions_status_check CHECK ((status = ANY (ARRAY['active'::text, 'expired'::text, 'invalid'::text, 'logged_out'::text, 'superseded'::text])))
);


--
-- Name: TABLE nju_sessions; Type: COMMENT; Schema: nova; Owner: -
--

COMMENT ON TABLE nova.nju_sessions IS 'Encrypted CASTGC state. At most one active/expired session per user.';


--
-- Name: COLUMN nju_sessions.castgc_sealed; Type: COMMENT; Schema: nova; Owner: -
--

COMMENT ON COLUMN nova.nju_sessions.castgc_sealed IS 'AES-256-GCM envelope, AAD = nova:castgc:<session id>. Never log or display.';


--
-- Name: oauth_authorization_codes; Type: TABLE; Schema: nova; Owner: -
--

CREATE TABLE nova.oauth_authorization_codes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    code_hash bytea NOT NULL,
    client_id text NOT NULL,
    user_id uuid NOT NULL,
    redirect_uri text NOT NULL,
    code_challenge text NOT NULL,
    scopes text[] DEFAULT '{}'::text[] NOT NULL,
    resource text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    consumed_at timestamp with time zone,
    CONSTRAINT oauth_authorization_codes_challenge_length CHECK (((char_length(code_challenge) >= 43) AND (char_length(code_challenge) <= 128))),
    CONSTRAINT oauth_authorization_codes_redirect_uri_length CHECK (((char_length(redirect_uri) >= 1) AND (char_length(redirect_uri) <= 2048))),
    CONSTRAINT oauth_authorization_codes_resource_length CHECK (((resource IS NULL) OR (char_length(resource) <= 2048)))
);


--
-- Name: TABLE oauth_authorization_codes; Type: COMMENT; Schema: nova; Owner: -
--

COMMENT ON TABLE nova.oauth_authorization_codes IS 'Short-lived, one-time authorization codes. Only the keyed code hash is stored.';


--
-- Name: oauth_clients; Type: TABLE; Schema: nova; Owner: -
--

CREATE TABLE nova.oauth_clients (
    client_id text NOT NULL,
    client_name text,
    redirect_uris text[] NOT NULL,
    grant_types text[] DEFAULT ARRAY['authorization_code'::text, 'refresh_token'::text] NOT NULL,
    response_types text[] DEFAULT ARRAY['code'::text] NOT NULL,
    token_endpoint_auth_method text DEFAULT 'none'::text NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_used_at timestamp with time zone,
    CONSTRAINT oauth_clients_client_name_length CHECK (((client_name IS NULL) OR (char_length(client_name) <= 200))),
    CONSTRAINT oauth_clients_public_only CHECK ((token_endpoint_auth_method = 'none'::text)),
    CONSTRAINT oauth_clients_redirect_uris_count CHECK (((cardinality(redirect_uris) >= 1) AND (cardinality(redirect_uris) <= 10)))
);


--
-- Name: TABLE oauth_clients; Type: COMMENT; Schema: nova; Owner: -
--

COMMENT ON TABLE nova.oauth_clients IS 'Dynamically registered MCP OAuth clients. Public clients only; no client secret is stored.';


--
-- Name: oauth_tokens; Type: TABLE; Schema: nova; Owner: -
--

CREATE TABLE nova.oauth_tokens (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    token_hash bytea NOT NULL,
    token_type text NOT NULL,
    client_id text NOT NULL,
    user_id uuid NOT NULL,
    scopes text[] DEFAULT '{}'::text[] NOT NULL,
    resource text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    revoked_at timestamp with time zone,
    last_used_at timestamp with time zone,
    CONSTRAINT oauth_tokens_resource_length CHECK (((resource IS NULL) OR (char_length(resource) <= 2048))),
    CONSTRAINT oauth_tokens_type_check CHECK ((token_type = ANY (ARRAY['access'::text, 'refresh'::text])))
);


--
-- Name: TABLE oauth_tokens; Type: COMMENT; Schema: nova; Owner: -
--

COMMENT ON TABLE nova.oauth_tokens IS 'Opaque OAuth access and refresh tokens. Only the keyed token hash is stored; raw tokens never reach the database.';


--
-- Name: users; Type: TABLE; Schema: nova; Owner: -
--

CREATE TABLE nova.users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    display_name text,
    status text DEFAULT 'active'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp with time zone,
    username text,
    identity jsonb DEFAULT '{}'::jsonb NOT NULL,
    identity_fetched_at timestamp with time zone,
    CONSTRAINT users_status_check CHECK ((status = ANY (ARRAY['active'::text, 'disabled'::text]))),
    CONSTRAINT users_username_not_blank CHECK (((username IS NULL) OR (btrim(username) <> ''::text)))
);


--
-- Name: TABLE users; Type: COMMENT; Schema: nova; Owner: -
--

COMMENT ON TABLE nova.users IS 'One row per real NJU user. The NJU principal is users.username; identity holds released CAS attributes.';

--
-- Name: agents; Type: TABLE; Schema: nova; Owner: -
--

CREATE TABLE nova.agents (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp with time zone,
    revoked_at timestamp with time zone,
    CONSTRAINT agents_name_length CHECK ((char_length(name) <= 80)),
    CONSTRAINT agents_name_not_blank CHECK ((btrim(name) <> ''::text))
);


--
-- Name: TABLE agents; Type: COMMENT; Schema: nova; Owner: -
--

COMMENT ON TABLE nova.agents IS 'A persistent Agent identity owned by one user (users 1:n agents). agent_sessions.agent_id links each MCP connection to this row; the same Agent keeps its id across reconnects.';



--
-- Name: db_principal; Type: TABLE; Schema: people; Owner: -
--

CREATE TABLE people.db_principal (
    role_name name NOT NULL,
    person_id uuid NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT db_principal_role_name_format CHECK (((role_name)::text ~ '^u_[0-9a-f]{32}$'::text))
);


--
-- Name: TABLE db_principal; Type: COMMENT; Schema: people; Owner: -
--

COMMENT ON TABLE people.db_principal IS 'Maps an opaque NOLOGIN child role to one person. Role names must not encode a student or staff number.';


--
-- Name: COLUMN db_principal.role_name; Type: COMMENT; Schema: people; Owner: -
--

COMMENT ON COLUMN people.db_principal.role_name IS 'Opaque u_<32 hex> name. The gateway may SET LOCAL ROLE to this role for one transaction.';


--
-- Name: person; Type: TABLE; Schema: people; Owner: -
--

CREATE TABLE people.person (
    person_id uuid NOT NULL,
    username text,
    status text DEFAULT 'active'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT person_status_check CHECK ((status = ANY (ARRAY['active'::text, 'disabled'::text]))),
    CONSTRAINT person_username_not_blank CHECK (((username IS NULL) OR (btrim(username) <> ''::text)))
);


--
-- Name: TABLE person; Type: COMMENT; Schema: people; Owner: -
--

COMMENT ON TABLE people.person IS 'One person per Nova user. person_id deliberately equals nova.users.id so no second identity namespace exists.';


--
-- Name: person_contact; Type: TABLE; Schema: people; Owner: -
--

CREATE TABLE people.person_contact (
    person_id uuid NOT NULL,
    email text,
    phone text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT person_contact_email_length CHECK (((email IS NULL) OR (char_length(email) <= 320))),
    CONSTRAINT person_contact_phone_length CHECK (((phone IS NULL) OR (char_length(phone) <= 64)))
);


--
-- Name: person_identity; Type: TABLE; Schema: people; Owner: -
--

CREATE TABLE people.person_identity (
    person_id uuid NOT NULL,
    kind text NOT NULL,
    value text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT person_identity_kind_length CHECK ((char_length(kind) <= 100)),
    CONSTRAINT person_identity_kind_not_blank CHECK ((btrim(kind) <> ''::text)),
    CONSTRAINT person_identity_value_length CHECK ((char_length(value) <= 2000))
);


--
-- Name: TABLE person_identity; Type: COMMENT; Schema: people; Owner: -
--

COMMENT ON TABLE people.person_identity IS 'Released CAS attributes, self-readable only. This is not an authentication source.';


--
-- Name: person_profile; Type: TABLE; Schema: people; Owner: -
--

CREATE TABLE people.person_profile (
    person_id uuid NOT NULL,
    display_name text,
    department text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT person_profile_department_length CHECK (((department IS NULL) OR (char_length(department) <= 200))),
    CONSTRAINT person_profile_display_name_length CHECK (((display_name IS NULL) OR (char_length(display_name) <= 200)))
);


--
-- Name: v_self_contact; Type: VIEW; Schema: people; Owner: -
--

CREATE VIEW people.v_self_contact WITH (security_barrier='true') AS
 SELECT person_id,
    email,
    phone,
    updated_at
   FROM people.person_contact c
  WHERE (person_id = ( SELECT dp.person_id
           FROM people.db_principal dp
          WHERE ((dp.role_name = CURRENT_USER) AND dp.enabled)));


--
-- Name: v_self_identity; Type: VIEW; Schema: people; Owner: -
--

CREATE VIEW people.v_self_identity WITH (security_barrier='true') AS
 SELECT person_id,
    kind,
    value,
    updated_at
   FROM people.person_identity i
  WHERE (person_id = ( SELECT dp.person_id
           FROM people.db_principal dp
          WHERE ((dp.role_name = CURRENT_USER) AND dp.enabled)))
  ORDER BY kind;


--
-- Name: v_self_profile; Type: VIEW; Schema: people; Owner: -
--

CREATE VIEW people.v_self_profile WITH (security_barrier='true') AS
 SELECT p.person_id,
    p.username,
    pr.display_name,
    pr.department,
    p.status,
    p.updated_at
   FROM (people.person p
     JOIN people.person_profile pr ON ((pr.person_id = p.person_id)))
  WHERE (p.person_id = ( SELECT dp.person_id
           FROM people.db_principal dp
          WHERE ((dp.role_name = CURRENT_USER) AND dp.enabled)));


--
-- Name: VIEW v_self_profile; Type: COMMENT; Schema: people; Owner: -
--

COMMENT ON VIEW people.v_self_profile IS 'The authenticated person may read only their own profile. No parameter can select another person.';


--
-- Name: agent_login_requests agent_login_requests_pkey; Type: CONSTRAINT; Schema: nova; Owner: -
--

ALTER TABLE ONLY nova.agent_login_requests
    ADD CONSTRAINT agent_login_requests_pkey PRIMARY KEY (id);


--
-- Name: agent_login_requests agent_login_requests_state_hash_key; Type: CONSTRAINT; Schema: nova; Owner: -
--

ALTER TABLE ONLY nova.agent_login_requests
    ADD CONSTRAINT agent_login_requests_state_hash_key UNIQUE (state_hash);


--
-- Name: agent_sessions agent_sessions_pkey; Type: CONSTRAINT; Schema: nova; Owner: -
--

ALTER TABLE ONLY nova.agent_sessions
    ADD CONSTRAINT agent_sessions_pkey PRIMARY KEY (id);


--
-- Name: agent_sessions agent_sessions_session_hash_key; Type: CONSTRAINT; Schema: nova; Owner: -
--

ALTER TABLE ONLY nova.agent_sessions
    ADD CONSTRAINT agent_sessions_session_hash_key UNIQUE (session_hash);


--
-- Name: events events_pkey; Type: CONSTRAINT; Schema: nova; Owner: -
--

ALTER TABLE ONLY nova.events
    ADD CONSTRAINT events_pkey PRIMARY KEY (id);


--
-- Name: nju_sessions nju_sessions_pkey; Type: CONSTRAINT; Schema: nova; Owner: -
--

ALTER TABLE ONLY nova.nju_sessions
    ADD CONSTRAINT nju_sessions_pkey PRIMARY KEY (id);


--
-- Name: oauth_authorization_codes oauth_authorization_codes_code_hash_key; Type: CONSTRAINT; Schema: nova; Owner: -
--

ALTER TABLE ONLY nova.oauth_authorization_codes
    ADD CONSTRAINT oauth_authorization_codes_code_hash_key UNIQUE (code_hash);


--
-- Name: oauth_authorization_codes oauth_authorization_codes_pkey; Type: CONSTRAINT; Schema: nova; Owner: -
--

ALTER TABLE ONLY nova.oauth_authorization_codes
    ADD CONSTRAINT oauth_authorization_codes_pkey PRIMARY KEY (id);


--
-- Name: oauth_clients oauth_clients_pkey; Type: CONSTRAINT; Schema: nova; Owner: -
--

ALTER TABLE ONLY nova.oauth_clients
    ADD CONSTRAINT oauth_clients_pkey PRIMARY KEY (client_id);


--
-- Name: oauth_tokens oauth_tokens_pkey; Type: CONSTRAINT; Schema: nova; Owner: -
--

ALTER TABLE ONLY nova.oauth_tokens
    ADD CONSTRAINT oauth_tokens_pkey PRIMARY KEY (id);


--
-- Name: oauth_tokens oauth_tokens_token_hash_key; Type: CONSTRAINT; Schema: nova; Owner: -
--

ALTER TABLE ONLY nova.oauth_tokens
    ADD CONSTRAINT oauth_tokens_token_hash_key UNIQUE (token_hash);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: nova; Owner: -
--

ALTER TABLE ONLY nova.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- Name: db_principal db_principal_person_id_key; Type: CONSTRAINT; Schema: people; Owner: -
--

ALTER TABLE ONLY people.db_principal
    ADD CONSTRAINT db_principal_person_id_key UNIQUE (person_id);


--
-- Name: db_principal db_principal_pkey; Type: CONSTRAINT; Schema: people; Owner: -
--

ALTER TABLE ONLY people.db_principal
    ADD CONSTRAINT db_principal_pkey PRIMARY KEY (role_name);


--
-- Name: person_contact person_contact_pkey; Type: CONSTRAINT; Schema: people; Owner: -
--

ALTER TABLE ONLY people.person_contact
    ADD CONSTRAINT person_contact_pkey PRIMARY KEY (person_id);


--
-- Name: person_identity person_identity_pkey; Type: CONSTRAINT; Schema: people; Owner: -
--

ALTER TABLE ONLY people.person_identity
    ADD CONSTRAINT person_identity_pkey PRIMARY KEY (person_id, kind);


--
-- Name: person person_pkey; Type: CONSTRAINT; Schema: people; Owner: -
--

ALTER TABLE ONLY people.person
    ADD CONSTRAINT person_pkey PRIMARY KEY (person_id);


--
-- Name: person_profile person_profile_pkey; Type: CONSTRAINT; Schema: people; Owner: -
--

ALTER TABLE ONLY people.person_profile
    ADD CONSTRAINT person_profile_pkey PRIMARY KEY (person_id);


--
-- Name: agent_login_requests_session_idx; Type: INDEX; Schema: nova; Owner: -
--

CREATE INDEX agent_login_requests_session_idx ON nova.agent_login_requests USING btree (agent_session_id, created_at DESC);


--
-- Name: agent_sessions_expires_idx; Type: INDEX; Schema: nova; Owner: -
--

CREATE INDEX agent_sessions_expires_idx ON nova.agent_sessions USING btree (expires_at) WHERE (revoked_at IS NULL);


--
-- Name: agent_sessions_user_live_idx; Type: INDEX; Schema: nova; Owner: -
--

CREATE INDEX agent_sessions_user_live_idx ON nova.agent_sessions USING btree (user_id, last_seen_at DESC) WHERE ((user_id IS NOT NULL) AND (revoked_at IS NULL));

CREATE INDEX agent_sessions_agent_live_idx ON nova.agent_sessions USING btree (agent_id, last_seen_at DESC) WHERE ((agent_id IS NOT NULL) AND (revoked_at IS NULL));

CREATE INDEX agents_user_created_idx ON nova.agents USING btree (user_id, created_at DESC);


--
-- Name: events_agent_session_occurred_idx; Type: INDEX; Schema: nova; Owner: -
--

CREATE INDEX events_agent_session_occurred_idx ON nova.events USING btree (agent_session_id, occurred_at DESC);


--
-- Name: events_type_occurred_idx; Type: INDEX; Schema: nova; Owner: -
--

CREATE INDEX events_type_occurred_idx ON nova.events USING btree (event_type, occurred_at DESC);


--
-- Name: events_user_occurred_idx; Type: INDEX; Schema: nova; Owner: -
--

CREATE INDEX events_user_occurred_idx ON nova.events USING btree (user_id, occurred_at DESC);

CREATE INDEX events_agent_occurred_idx ON nova.events USING btree (agent_id, occurred_at DESC);


--
-- Name: nju_sessions_due_idx; Type: INDEX; Schema: nova; Owner: -
--

CREATE INDEX nju_sessions_due_idx ON nova.nju_sessions USING btree (next_check_at) WHERE (status = 'active'::text);


--
-- Name: nju_sessions_one_live_per_user; Type: INDEX; Schema: nova; Owner: -
--

CREATE UNIQUE INDEX nju_sessions_one_live_per_user ON nova.nju_sessions USING btree (user_id) WHERE (status = ANY (ARRAY['active'::text, 'expired'::text]));


--
-- Name: nju_sessions_user_created_idx; Type: INDEX; Schema: nova; Owner: -
--

CREATE INDEX nju_sessions_user_created_idx ON nova.nju_sessions USING btree (user_id, created_at DESC);


--
-- Name: oauth_authorization_codes_expires_idx; Type: INDEX; Schema: nova; Owner: -
--

CREATE INDEX oauth_authorization_codes_expires_idx ON nova.oauth_authorization_codes USING btree (expires_at) WHERE (consumed_at IS NULL);


--
-- Name: oauth_tokens_client_live_idx; Type: INDEX; Schema: nova; Owner: -
--

CREATE INDEX oauth_tokens_client_live_idx ON nova.oauth_tokens USING btree (client_id, created_at DESC) WHERE (revoked_at IS NULL);


--
-- Name: oauth_tokens_expires_idx; Type: INDEX; Schema: nova; Owner: -
--

CREATE INDEX oauth_tokens_expires_idx ON nova.oauth_tokens USING btree (expires_at) WHERE (revoked_at IS NULL);


--
-- Name: oauth_tokens_user_live_idx; Type: INDEX; Schema: nova; Owner: -
--

CREATE INDEX oauth_tokens_user_live_idx ON nova.oauth_tokens USING btree (user_id, client_id, created_at DESC) WHERE (revoked_at IS NULL);


--
-- Name: users_username_lower_key; Type: INDEX; Schema: nova; Owner: -
--

CREATE UNIQUE INDEX users_username_lower_key ON nova.users USING btree (lower(username));


--
-- Name: person_username_lower_key; Type: INDEX; Schema: people; Owner: -
--

CREATE UNIQUE INDEX person_username_lower_key ON people.person USING btree (lower(username)) WHERE (username IS NOT NULL);


--
-- Name: users users_sync_person; Type: TRIGGER; Schema: nova; Owner: -
--

CREATE TRIGGER users_sync_person AFTER INSERT OR UPDATE OF username, display_name, status ON nova.users FOR EACH ROW EXECUTE FUNCTION people.sync_person_from_user();


--
-- Name: agent_login_requests agent_login_requests_agent_session_id_fkey; Type: FK CONSTRAINT; Schema: nova; Owner: -
--

ALTER TABLE ONLY nova.agent_login_requests
    ADD CONSTRAINT agent_login_requests_agent_session_id_fkey FOREIGN KEY (agent_session_id) REFERENCES nova.agent_sessions(id) ON DELETE CASCADE;


--
-- Name: agent_sessions agent_sessions_user_id_fkey; Type: FK CONSTRAINT; Schema: nova; Owner: -
--

ALTER TABLE ONLY nova.agent_sessions
    ADD CONSTRAINT agent_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES nova.users(id) ON DELETE CASCADE;


--
-- Name: events events_agent_session_id_fkey; Type: FK CONSTRAINT; Schema: nova; Owner: -
--

ALTER TABLE ONLY nova.events
    ADD CONSTRAINT events_agent_session_id_fkey FOREIGN KEY (agent_session_id) REFERENCES nova.agent_sessions(id) ON DELETE SET NULL;


--
-- Name: events events_session_id_fkey; Type: FK CONSTRAINT; Schema: nova; Owner: -
--

ALTER TABLE ONLY nova.events
    ADD CONSTRAINT events_session_id_fkey FOREIGN KEY (session_id) REFERENCES nova.nju_sessions(id) ON DELETE SET NULL;


--
-- Name: events events_user_id_fkey; Type: FK CONSTRAINT; Schema: nova; Owner: -
--

ALTER TABLE ONLY nova.events
    ADD CONSTRAINT events_user_id_fkey FOREIGN KEY (user_id) REFERENCES nova.users(id) ON DELETE SET NULL;


--
-- Name: nju_sessions nju_sessions_user_id_fkey; Type: FK CONSTRAINT; Schema: nova; Owner: -
--

ALTER TABLE ONLY nova.nju_sessions
    ADD CONSTRAINT nju_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES nova.users(id) ON DELETE CASCADE;


--
-- Name: oauth_authorization_codes oauth_authorization_codes_client_id_fkey; Type: FK CONSTRAINT; Schema: nova; Owner: -
--

ALTER TABLE ONLY nova.oauth_authorization_codes
    ADD CONSTRAINT oauth_authorization_codes_client_id_fkey FOREIGN KEY (client_id) REFERENCES nova.oauth_clients(client_id) ON DELETE CASCADE;


--
-- Name: oauth_authorization_codes oauth_authorization_codes_user_id_fkey; Type: FK CONSTRAINT; Schema: nova; Owner: -
--

ALTER TABLE ONLY nova.oauth_authorization_codes
    ADD CONSTRAINT oauth_authorization_codes_user_id_fkey FOREIGN KEY (user_id) REFERENCES nova.users(id) ON DELETE CASCADE;


--
-- Name: oauth_tokens oauth_tokens_client_id_fkey; Type: FK CONSTRAINT; Schema: nova; Owner: -
--

ALTER TABLE ONLY nova.oauth_tokens
    ADD CONSTRAINT oauth_tokens_client_id_fkey FOREIGN KEY (client_id) REFERENCES nova.oauth_clients(client_id) ON DELETE CASCADE;


--
-- Name: oauth_tokens oauth_tokens_user_id_fkey; Type: FK CONSTRAINT; Schema: nova; Owner: -
--

ALTER TABLE ONLY nova.oauth_tokens
    ADD CONSTRAINT oauth_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES nova.users(id) ON DELETE CASCADE;


--
-- Name: db_principal db_principal_person_id_fkey; Type: FK CONSTRAINT; Schema: people; Owner: -
--

ALTER TABLE ONLY people.db_principal
    ADD CONSTRAINT db_principal_person_id_fkey FOREIGN KEY (person_id) REFERENCES people.person(person_id) ON DELETE CASCADE;


--
-- Name: person_contact person_contact_person_id_fkey; Type: FK CONSTRAINT; Schema: people; Owner: -
--

ALTER TABLE ONLY people.person_contact
    ADD CONSTRAINT person_contact_person_id_fkey FOREIGN KEY (person_id) REFERENCES people.person(person_id) ON DELETE CASCADE;


--
-- Name: person_identity person_identity_person_id_fkey; Type: FK CONSTRAINT; Schema: people; Owner: -
--

ALTER TABLE ONLY people.person_identity
    ADD CONSTRAINT person_identity_person_id_fkey FOREIGN KEY (person_id) REFERENCES people.person(person_id) ON DELETE CASCADE;


--
-- Name: person person_person_id_fkey; Type: FK CONSTRAINT; Schema: people; Owner: -
--

ALTER TABLE ONLY people.person
    ADD CONSTRAINT person_person_id_fkey FOREIGN KEY (person_id) REFERENCES nova.users(id) ON DELETE CASCADE;


--
-- Name: person_profile person_profile_person_id_fkey; Type: FK CONSTRAINT; Schema: people; Owner: -
--

ALTER TABLE ONLY people.person_profile
    ADD CONSTRAINT person_profile_person_id_fkey FOREIGN KEY (person_id) REFERENCES people.person(person_id) ON DELETE CASCADE;

--
-- Name: agents agents_pkey; Type: CONSTRAINT; Schema: nova; Owner: -
--

ALTER TABLE ONLY nova.agents
    ADD CONSTRAINT agents_pkey PRIMARY KEY (id);


--
-- Name: agents agents_user_id_fkey; Type: FK CONSTRAINT; Schema: nova; Owner: -
--

ALTER TABLE ONLY nova.agents
    ADD CONSTRAINT agents_user_id_fkey FOREIGN KEY (user_id) REFERENCES nova.users(id) ON DELETE CASCADE;


--
-- Name: agent_sessions agent_sessions_agent_id_fkey; Type: FK CONSTRAINT; Schema: nova; Owner: -
--

ALTER TABLE ONLY nova.agent_sessions
    ADD CONSTRAINT agent_sessions_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES nova.agents(id) ON DELETE SET NULL;


--
-- Name: events events_agent_id_fkey; Type: FK CONSTRAINT; Schema: nova; Owner: -
--

ALTER TABLE ONLY nova.events
    ADD CONSTRAINT events_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES nova.agents(id) ON DELETE SET NULL;

RESET check_function_bodies;
