# API Reference

This document describes the REST API endpoints for Apex Family Tree (AFT). All endpoints are prefixed with `/api`.

---

## Common Patterns

### Authentication

Most endpoints require authentication via JWT access tokens stored in HttpOnly cookies. The token is set automatically on login and sent with every request.

| Header/Cookie | Purpose |
|---|---|
| `access_token` (cookie) | JWT access token (15 min TTL) |
| `refresh_token` (cookie) | JWT refresh token (7 day TTL) |

### Error Format

All errors return a consistent JSON structure:

```json
{
  "error": "Short error code",
  "message": "Human-readable description",
  "details": []  // Optional: validation error details
}
```

### Common HTTP Status Codes

| Status | Meaning |
|---|---|
| `200` | Success |
| `201` | Created |
| `400` | Bad request (validation error) |
| `401` | Unauthorized (missing or invalid token) |
| `403` | Forbidden (insufficient role) |
| `404` | Resource not found |
| `409` | Conflict (duplicate resource) |
| `500` | Internal server error |
| `503` | Setup required (no admin exists yet) |

### Pagination

List endpoints support pagination via query parameters:

| Parameter | Type | Default | Description |
|---|---|---|---|
| `page` | Integer | `1` | Page number (1-based) |
| `limit` | Integer | `20` | Items per page |
| `search` | String | — | Full-text search query (where supported) |

Paginated responses include metadata:

```json
{
  "data": [...],
  "pagination": {
    "page": 1,
    "limit": 20,
    "total": 150,
    "totalPages": 8
  }
}
```

---

## Health

### `GET /api/health`

Health check endpoint. No authentication required.

**Response:**
```json
{
  "status": "ok",
  "timestamp": "2025-01-15T10:30:00.000Z"
}
```

---

## Auth Endpoints

### `POST /api/auth/setup`

First-run admin account creation. Only available when no users exist.

**Request:**
```json
{
  "email": "admin@example.com",
  "display_name": "Admin User",
  "password": "securepassword"
}
```

**Response:** `201 Created`
```json
{
  "user": {
    "id": "uuid",
    "email": "admin@example.com",
    "display_name": "Admin User",
    "role": "admin",
    "status": "active"
  }
}
```

Sets `access_token` and `refresh_token` cookies.

---

### `POST /api/auth/login`

Authenticate with email and password.

**Request:**
```json
{
  "email": "user@example.com",
  "password": "password"
}
```

**Response:** `200 OK`
```json
{
  "user": {
    "id": "uuid",
    "email": "user@example.com",
    "display_name": "User Name",
    "role": "editor",
    "status": "active"
  }
}
```

Sets `access_token` and `refresh_token` cookies.

---

### `POST /api/auth/logout`

Log out the current user. Clears auth cookies and invalidates the refresh token.

**Response:** `200 OK`
```json
{
  "message": "Logged out"
}
```

---

### `POST /api/auth/refresh`

Refresh the access token using the refresh token cookie. Implements token rotation (old refresh token is invalidated).

**Response:** `200 OK`
```json
{
  "user": { ... }
}
```

Sets new `access_token` and `refresh_token` cookies.

---

### `GET /api/auth/me`

Get the currently authenticated user's profile.

**Requires:** Authentication

**Response:** `200 OK`
```json
{
  "user": {
    "id": "uuid",
    "email": "user@example.com",
    "display_name": "User Name",
    "role": "editor",
    "status": "active",
    "home_person_id": "uuid-or-null"
  }
}
```

---

## People Endpoints

All people endpoints require authentication. Write operations require at least **Limited Editor** role.

### `GET /api/v1/people`

List persons with optional search and pagination.

**Query Parameters:**

| Parameter | Type | Description |
|---|---|---|
| `page` | Integer | Page number |
| `limit` | Integer | Items per page |
| `search` | String | Full-text search across names |

**Response:** `200 OK`
```json
{
  "data": [
    {
      "id": "uuid",
      "sex": "M",
      "is_living": true,
      "is_private": false,
      "gedcom_id": "@I1@",
      "names": [
        {
          "id": "uuid",
          "name_type": "birth",
          "prefix": null,
          "given_name": "John",
          "surname": "Doe",
          "suffix": null,
          "is_primary": true
        }
      ]
    }
  ],
  "pagination": { ... }
}
```

---

### `POST /api/v1/people`

Create a new person.

**Requires:** Limited Editor+

**Request:**
```json
{
  "sex": "M",
  "is_living": true,
  "is_private": false,
  "names": [
    {
      "name_type": "birth",
      "given_name": "John",
      "surname": "Doe",
      "is_primary": true
    }
  ]
}
```

**Response:** `201 Created`

---

### `GET /api/v1/people/:id`

Get a person by ID, including names.

**Response:** `200 OK`

---

### `PUT /api/v1/people/:id`

Update a person's attributes.

**Requires:** Limited Editor+

---

### `DELETE /api/v1/people/:id`

Delete a person (soft delete).

**Requires:** Editor+

**Response:** `200 OK`

---

### `GET /api/v1/people/:id/relationships`

Get the families a person belongs to — one entry per family, as a child
(`child_family`) and as a spouse (`parent_family`). Children are listed oldest
first, by birth date where one is recorded.

A `child_family` entry also carries the relatives the family itself does not
hold: `step_parents` groups the people each parent married apart from the other
parent, `half_siblings` the children of one parent by someone else, and
`step_siblings` the children of that parent's spouse by someone else. Each group
names the parent the connection runs through, because with both parents
remarried an unlabelled list cannot be read. All three are empty on a
`parent_family` entry.

Step-parents are listed even when they brought no children of their own, and
are ordered earliest marriage first with undated unions last.

Every child row carries its `role` — `child`, `adopted`, `foster` or `step`.

**Response:** `200 OK`
```json
[
  {
    "family_id": "fam-1",
    "type": "child_family",
    "role": "child",
    "spouse1": { "id": "per-2", "given_name": "Raymond", "surname": "LeFort" },
    "spouse2": { "id": "per-3", "given_name": "Eunice", "surname": "LeFort" },
    "children": [
      { "id": "fm-1", "family_id": "fam-1", "person_id": "per-1", "role": "child",
        "given_name": "Raymond", "surname": "LeFort" }
    ],
    "step_parents": [
      {
        "via": { "id": "per-2", "given_name": "Raymond", "surname": "LeFort" },
        "people": [{ "id": "per-8", "given_name": "Betty", "surname": "Mercier" }]
      }
    ],
    "half_siblings": [
      {
        "via": { "id": "per-2", "given_name": "Raymond", "surname": "LeFort" },
        "children": [
          { "id": "fm-4", "family_id": "fam-2", "person_id": "per-9", "role": "child",
            "given_name": "Harold", "surname": "Blake" }
        ]
      }
    ],
    "step_siblings": []
  }
]
```

---

### `GET /api/v1/people/:id/companions`

A person's pets: `own` are linked to the person, `households` to a family they
belong to as a `partner` or a `child`. Every household is listed, including
those with no pets. Household pets that died before the person was born are in
`hidden_before_birth` instead of `animals`.

**Response:** `200 OK`
```json
{
  "own": [
    { "animal": { "id": "ani-1", "title": "Rex", ... },
      "link": { "link_id": "rel-1", "keeper_type": "person", ... },
      "also_with": [] }
  ],
  "households": [
    { "family_id": "fam-1", "family_title": "John Smith & Mary Jones",
      "member_role": "child", "animals": [...], "hidden_before_birth": [...] }
  ]
}
```

---

### `POST /api/v1/people/:id/relationships`

Add a relationship for a person.

**Requires:** Limited Editor+

**Request:**
```json
{
  "related_person_id": "uuid",
  "relationship_type": "biological"
}
```

---

## Family Endpoints

### `GET /api/v1/families`

List families with pagination.

---

### `POST /api/v1/families`

Create a family unit.

**Requires:** Limited Editor+

**Request:**
```json
{
  "spouse1_id": "uuid",
  "spouse2_id": "uuid",
  "marriage_date": "15 JUN 1990",
  "marriage_place": "New York, NY"
}
```

**Response:** `201 Created`

---

### `GET /api/v1/families/:id`

Get a family with all members (spouses, children).

---

### `PUT /api/v1/families/:id`

Update a family record.

**Requires:** Limited Editor+

---

### `DELETE /api/v1/families/:id`

Delete a family unit.

**Requires:** Editor+

---

### `GET /api/v1/families/:id/companions`

List the pets linked to this household, as an array of the same
`animal` / `link` / `also_with` entries.

---

## Pet Endpoints

The app says "pets"; the API and the archive object type say `animal`.

### `GET /api/v1/animals`

List pets, most recently changed first.

**Query Parameters:**

| Parameter | Type | Default | Description |
|---|---|---|---|
| `limit` | Integer | `50` | Items to return (1–200) |
| `cursor` | String | — | `next_cursor` from the previous response |
| `q` | String | — | Match on name, summary, species, breed or description |

**Response:** `200 OK` with `data`, `next_cursor` and `total_count`.

---

### `POST /api/v1/animals`

Create a pet. It has no keeper until one is added.

**Requires:** Limited Editor+

**Request:**
```json
{
  "title": "Rex",
  "species": "Dog",
  "breed": "Labrador Retriever",
  "sex": "male",
  "birth_date": "ABT 2011",
  "death_date": "OCT 2024",
  "description": "",
  "privacy_level": "family"
}
```

Only `title`, the pet's name, is required. `sex` is `male`, `female` or
`unknown`. `summary` and `cover_artifact_id`, the id of an artifact, are also
accepted.

---

### `GET /api/v1/animals/:id`

Get a pet with its `keepers`, `connected_objects` and `timeline`. The timeline
is derived from dates stored elsewhere and cannot be written.

---

### `PUT /api/v1/animals/:id`

Update a pet. Takes the same fields as creating one.

**Requires:** Limited Editor+

---

### `DELETE /api/v1/animals/:id`

Delete a pet (soft delete).

**Requires:** Editor+

**Response:** `204 No Content`

---

### `GET /api/v1/animals/:id/keepers`

List who the pet lived with.

---

### `POST /api/v1/animals/:id/keepers`

Add a keeper: one person, or one household. The same keeper can be added more
than once, for separate stays.

**Requires:** Limited Editor+

**Request:**
```json
{
  "keeper_id": "person-or-family-id",
  "from": "JUN 2011",
  "to": "AUG 2022",
  "label": "",
  "notes": ""
}
```

Only `keeper_id` is required.

---

### `PUT /api/v1/animals/:id/keepers/:linkId`

Update a keeper's `from`, `to`, `label` or `notes`. `linkId` is the keeper's
`link_id`. The keeper itself cannot be changed.

**Requires:** Limited Editor+

---

### `DELETE /api/v1/animals/:id/keepers/:linkId`

Remove a keeper (soft delete).

**Requires:** Limited Editor+

**Response:** `204 No Content`

---

## Event Endpoints

### `POST /api/v1/events/people/:personId/events`

Create a life event for a person.

**Requires:** Limited Editor+

**Request:**
```json
{
  "event_type": "birth",
  "event_date": "15 MAR 1950",
  "event_place": "Chicago, IL",
  "description": "",
  "source_url": "https://example.com/obituary",
  "source_url_checked_at": "2026-10-11"
}
```

`source_url` and `source_url_checked_at` are optional and record where the event
was read, in place of putting a link in the description.

`source_url` must be a complete `http` or `https` address, at most 2048
characters; it is rendered as a link, so any other scheme is rejected with
`400`. `source_url_checked_at` is the day the link was last confirmed to
resolve and must be a plain `YYYY-MM-DD` date — it is not a GEDCOM date and
accepts no qualifier. Sending either as `""` clears it.

Both are accepted by `POST /api/v1/events` and `PUT /api/v1/events/:id` on the
same terms. `source_url` is exported as the event's `WWW` tag in GEDCOM;
`source_url_checked_at` is internal housekeeping and is not exported.

Supported event types: `birth`, `death`, `marriage`, `burial`, `baptism`, `christening`, `adoption`, `bar_mitzvah`, `bat_mitzvah`, `census`, `divorce`, `emigration`, `immigration`, `military`, `naturalization`, `occupation`, `probate`, `retirement`, `will`, `custom`.

---

### `PUT /api/v1/events/people/:personId/events/:id`

Update a life event.

**Requires:** Limited Editor+

---

### `DELETE /api/v1/events/people/:personId/events/:id`

Delete a life event.

**Requires:** Editor+

---

## Tree Endpoints

### `GET /api/v1/tree/companions`

How many pets each person and household has, keyed by person id and family id.
Those with none are left out. A pet with several stays with one keeper counts
once.

**Response:** `200 OK`
```json
{
  "persons": { "per-1": 2 },
  "households": { "fam-1": 1 }
}
```

---

### `GET /api/v1/tree/:personId`

Get the tree data centered on a person.

**Response:** `200 OK`
```json
{
  "person": { ... },
  "families": [...],
  "ancestors": [...],
  "descendants": [...]
}
```

---

### `GET /api/v1/tree/:personId/ancestors`

Get ancestor tree for a person.

**Query Parameters:**

| Parameter | Type | Default | Description |
|---|---|---|---|
| `generations` | Integer | `3` | Number of ancestor generations (2–6) |

---

### `GET /api/v1/tree/:personId/descendants`

Get descendant tree for a person.

**Query Parameters:**

| Parameter | Type | Default | Description |
|---|---|---|---|
| `generations` | Integer | `3` | Number of descendant generations (2–6) |

---

## Media Endpoints

### `POST /api/v1/media`

Upload a media file (multipart/form-data).

**Requires:** Limited Editor+

**Form Fields:**

| Field | Type | Description |
|---|---|---|
| `file` | File | The media file (JPG, PNG, PDF) |
| `person_id` | String | Person to attach media to |
| `caption` | String | Optional description |

**Limits:** Photos 10 MB, documents 50 MB.

**Response:** `201 Created`

---

### `GET /api/v1/media/:id`

Get media item metadata.

---

### `DELETE /api/v1/media/:id`

Delete a media item and its file.

**Requires:** Editor+

---

### `GET /api/v1/media/people/:id/media`

Get all media for a person.

---

### `POST /api/v1/media/people/:id/media`

Link an existing media item to a person.

**Requires:** Limited Editor+

---

## Source Endpoints

### `GET /api/v1/sources`

List all sources with pagination.

---

### `POST /api/v1/sources`

Create a source record.

**Requires:** Limited Editor+

**Request:**
```json
{
  "title": "1920 US Federal Census",
  "author": "US Census Bureau",
  "publisher": "National Archives",
  "publication_date": "1920",
  "url": "https://example.com",
  "repository_id": "uuid-or-null"
}
```

---

### `PUT /api/v1/sources/:id`

Update a source.

**Requires:** Limited Editor+

---

### `DELETE /api/v1/sources/:id`

Delete a source.

**Requires:** Editor+

---

### `POST /api/v1/sources/:id/citations`

Create a citation linking a source to an entity (person, event, family).

**Requires:** Limited Editor+

**Request:**
```json
{
  "cited_entity_type": "person",
  "cited_entity_id": "uuid",
  "citation_page": "Page 42, Line 7",
  "citation_text": "Listed as head of household"
}
```

---

## GEDCOM Endpoints

### `POST /api/v1/gedcom/import`

Upload and validate a GEDCOM file (multipart/form-data).

**Requires:** Editor+

**Form Fields:**

| Field | Type | Description |
|---|---|---|
| `file` | File | The `.ged` file |

**Response:** `200 OK`
```json
{
  "jobId": "uuid",
  "status": "validated",
  "summary": {
    "individuals": 150,
    "families": 45,
    "sources": 12,
    "mediaReferences": 8,
    "unrecognizedTags": ["_MILT", "_ADDR"],
    "validationErrors": []
  },
  "conflicts": 3
}
```

---

### `GET /api/v1/gedcom/import/:jobId`

Get import job status and progress.

---

### `GET /api/v1/gedcom/import/:jobId/conflicts`

Get unresolved conflicts for an import job.

**Response:** `200 OK`
```json
{
  "conflicts": [
    {
      "id": "uuid",
      "xref": "@I42@",
      "record_type": "individual",
      "field_name": "birth_date",
      "existing_value": "15 MAR 1920",
      "incoming_value": "ABT 1920",
      "resolution": null
    }
  ]
}
```

---

### `POST /api/v1/gedcom/import/:jobId/conflicts`

Resolve import conflicts in bulk.

**Requires:** Editor+

**Request:**
```json
{
  "resolutions": [
    { "conflict_id": "uuid", "resolution": "skip" },
    { "conflict_id": "uuid", "resolution": "overwrite" },
    { "conflict_id": "uuid", "resolution": "merge" }
  ]
}
```

---

### `POST /api/v1/gedcom/import/:jobId/process`

Start processing the import after validation and conflict resolution.

**Requires:** Editor+

**Response:** `200 OK`
```json
{
  "status": "completed",
  "statistics": {
    "personsAdded": 147,
    "personsUpdated": 3,
    "personsSkipped": 0,
    "familiesLinked": 45,
    "eventsCreated": 320,
    "sourcesCreated": 12
  }
}
```

---

### `POST /api/v1/gedcom/export`

Start a GEDCOM export job.

**Request:**
```json
{
  "gedcom_version": "5.5.1",
  "scope": "full",
  "scope_person_id": null,
  "scope_start_date": null,
  "scope_end_date": null,
  "media_option": "links"
}
```

**Scope options:** `full`, `ancestors`, `descendants`, `date_range`

**Media options:** `links`, `embedded`, `zip`

**Response:** `201 Created`
```json
{
  "jobId": "uuid",
  "status": "processing"
}
```

---

### `GET /api/v1/gedcom/export/:jobId`

Get export job status.

---

### `GET /api/v1/gedcom/export/:jobId/download`

Download the completed GEDCOM export file.

**Response:** File download (`.ged` or `.zip`)

---

## Home Person Endpoints

### `GET /api/v1/home-person`

Get the authenticated user's home person.

**Response:** `200 OK`
```json
{
  "home_person_id": "uuid-or-null"
}
```

---

### `PUT /api/v1/home-person`

Set the authenticated user's home person.

**Requires:** Editor+

**Request:**
```json
{
  "person_id": "uuid"
}
```

---

## Admin Endpoints

All admin endpoints require **Admin** role.

### `GET /api/v1/admin/users`

List all users with role counts.

**Response:** `200 OK`
```json
{
  "users": [
    {
      "id": "uuid",
      "email": "user@example.com",
      "display_name": "User Name",
      "role": "editor",
      "status": "active",
      "last_login_at": "2025-01-15T10:30:00.000Z"
    }
  ],
  "roleCounts": {
    "admin": 1,
    "editor": 2,
    "limited_editor": 3,
    "viewer": 5
  }
}
```

---

### `POST /api/v1/admin/users/invite`

Send a user invitation.

**Request:**
```json
{
  "email": "newuser@example.com",
  "role": "viewer",
  "message": "Welcome to our family tree!"
}
```

**Response:** `201 Created`

---

### `GET /api/v1/admin/users/:id`

Get a user's details.

---

### `PUT /api/v1/admin/users/:id`

Update a user (role, status).

**Request:**
```json
{
  "role": "editor",
  "status": "active"
}
```

---

### `DELETE /api/v1/admin/users/:id`

Permanently delete a user account.

---

### `GET /api/v1/admin/settings`

Get all application settings. Encrypted values are masked.

**Response:** `200 OK`
```json
{
  "settings": [
    {
      "key": "site_name",
      "value": "Family Tree",
      "value_type": "string"
    },
    {
      "key": "smtp_password",
      "value": "********",
      "value_type": "encrypted"
    }
  ]
}
```

---

### `PUT /api/v1/admin/settings`

Update application settings in bulk.

**Request:**
```json
{
  "settings": [
    { "key": "site_name", "value": "The Johnson Family" },
    { "key": "smtp_host", "value": "smtp.gmail.com" }
  ]
}
```

---

### `GET /api/v1/admin/features`

Get all feature flags.

**Response:** `200 OK`
```json
{
  "features": [
    {
      "key": "gedcom_import",
      "enabled": true,
      "description": "GEDCOM file import functionality"
    }
  ]
}
```

---

### `PUT /api/v1/admin/features/:key`

Toggle a feature flag.

**Request:**
```json
{
  "enabled": true
}
```

### `GET /api/v1/admin/public-tree`

The public tree's settings, how many people they publish, and why the rest are hidden.
Add `?years=90` to preview a different limit without saving it.

**Response (200):**
```json
{
  "settings": {
    "enabled": false, "years": 100, "title": "", "login_link": true, "invite_requests": true,
    "search_engines": false
  },
  "site_url": "https://tree.example.com",
  "stats": {
    "years": 100, "total": 1000, "public": 600, "living": 250, "private": 10,
    "recent": 80, "no_dates": 50, "no_death_record": 10
  }
}
```

`no_dates` and `no_death_record` are the people listed for research under **Tools → Tree Issues**.

### `PUT /api/v1/admin/public-tree`

**Request:** any of the settings above, such as `{ "enabled": true }`. The rest are left alone. `years` is a whole number from 75 to 300,
and `search_engines` can only be turned on once a site address is set (`site_url`, `null` until then).
The response is the same as for `GET`. Changes are written to the audit log. `PUT /api/v1/admin/settings` refuses these settings.

---

## Public Tree Endpoints

The only `/api/v1` endpoints that need no sign-in. They answer `404` until an admin turns the public tree on
(an admin who is signed in can read them before that), and are limited to 120 requests a minute per address.

What they can return:

- **People** marked neither living nor private, with at least one birth, christening, baptism, marriage, divorce,
  death, burial or cremation more than `years` old. Someone with no death, burial or cremation on record is held
  back until 110 years after their birth, or their oldest date if no birth is recorded.
- **Events** of those types, each only once it is more than `years` old, with a date and a place (without any street
  address). A marriage or divorce is left out if the other spouse is hidden.
- **`public_override`**, set on a person by an admin through `PUT /api/v1/people/:id`, publishes someone who has no
  usable dates or no death on record. It never publishes anyone living or private, or an event that is too recent.

Notes, sources, media, stories and every other event type are never returned. Someone hidden gets the same `404` as
someone who does not exist.

### `GET /api/v1/public`

`{ "title": "The Hollis Family", "years": 100, "people": 600, "enabled": true, "account_requests": true }`

`enabled` is `false` only for an admin looking before the tree is turned on.

### `GET /api/v1/public/surnames`

`{ "data": [{ "surname": "Hollis", "count": 41 }] }`, most common first.

### `GET /api/v1/public/people`

| Parameter | Description |
|---|---|
| `surname`, `given` | Matches from the start of any word, ignoring case and accents |
| `place` | Matches any part of a place shown for the person |
| `born_from`, `born_to` | Birth years, inclusive |
| `page`, `limit` | Numbered pages; 25 to a page by default, 100 at most |

**Response (200):**
```json
{
  "data": [{
    "id": "…", "name": "Henry Brandt", "lifespan": "b. 1890",
    "birth": { "date": "4 Feb 1890", "place": "Reading, Pennsylvania" },
    "death": null,
    "spouses": [{ "id": "…", "name": "Ruth Mercer", "lifespan": "1892–1919" }]
  }],
  "page": 1, "total_pages": 1, "total_count": 1
}
```

### `GET /api/v1/public/people/:id`

One person: `id`, `name`, `lifespan`, `surname`, `events`, `parents` (with `siblings`) and `unions` (with `children`).

### Pages for search engines

Served outside `/api`, in production builds only:

| Path | What it is |
|---|---|
| `/public`, `/public/people/:id` | The app, with the page's title, description and text already in the HTML. Sent with `X-Robots-Tag: noindex` unless `search_engines` is on. Searches always are |
| `/sitemap.xml` | Every public person's address. `404` unless `search_engines` is on |
| `/robots.txt` | Blocks nothing, because a search engine has to fetch a page to see `noindex`. Links the sitemap when there is one |

Every other page of the app is sent with `noindex`.

---

## User Registration Endpoint

### `POST /api/auth/register/:token`

Register using an invitation token.

**Request:**
```json
{
  "first_name": "Jane",
  "last_name": "Doe",
  "password": "securepassword"
}
```

**Response:** `201 Created` — Sets auth cookies and returns user profile.

---

## AI Intake Endpoints

Admin or editor, with the `ai_intake` feature flag on. Base path `/api/v1/intake`.

| Route | What it does |
|---|---|
| `GET /` | Recent submissions |
| `POST /` | Submit `{ "text": "..." }`, or multipart with `file` and optional `text`. Returns `202` with `intakeItemId` |
| `GET /:id` | Submission status |
| `GET /:id/file` | The source file, pending or committed. Images and PDFs open in the browser; other types download |
| `GET /:id/proposals` | Proposed facts and any conflicts |
| `POST /:id/conflicts/:conflictId` | `{ "resolution": "accept_incoming" \| "keep_existing" }` answers which date to keep |
| `POST /:id/proposals/:proposalId` | Decide one: `{ "decision": "accept" \| "edit" \| "reject", "editedPayload": {} }` |
| `POST /:id/decisions` | `{ "mode": "accept_unmatched" }` accepts every undecided proposal except people who may already be in the tree. Returns `{ "accepted": n }` |
| `GET /:id/messages` | The conversation about this submission, and whether a reply is `pending` |
| `POST /:id/messages` | `{ "message": "..." }` (up to 2000 characters). The assistant turns it into decisions and edits on the staged facts; nothing is committed. `409` while a reply is pending |
| `POST /:id/commit` | Write the accepted facts to the tree. Every proposal must be decided and every date conflict answered |
| `POST /scan-suggestions` | Admin only. Propose facts from transcribed artifacts |

Decisions return `409` once the submission is no longer awaiting review. An edit may change
names, dates, places, types and statements; references and citations stay as extracted.
A later accept or reject keeps the saved edit.
Edited dates must be a year, `YYYY-MM-DD`, `ABT`/`BEF`/`AFT`/`CAL`/`EST` followed by one of
those, or `BET x AND y`.

A commit saves at most one birth and one death per person. When a birth or death date differs
from a matched person's, `GET /:id/proposals` lists it as a conflict with no `resolution`;
it can be answered there or in the conversation. A date in the tree is replaced only by
answering `accept_incoming`, and an answer is dropped if either date changes. A place already
in the tree is never overwritten; differences are returned as conflicts after commit.

---

## Related Docs

- [Architecture](Architecture.md) — System design and component overview
- [Development Setup](Development-Setup.md) — Local development environment
- [Configuration](Configuration.md) — Environment variables and settings
