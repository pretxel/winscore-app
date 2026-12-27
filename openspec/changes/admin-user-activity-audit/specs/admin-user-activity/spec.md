# Spec Delta

## Purpose

Let the pool owner judge from the admin area whether players are using the product, where new players stall and who has stopped playing, without querying the database by hand.

## ADDED Requirements

### Requirement: Presence and participation are measured separately

The activity view SHALL show the number of distinct players seen and the number participating within the last 7, 30 and 90 days. A player is participating when they saved a prediction, answered a quiz question, joined a group or reacted to a recap. A player is seen when they signed in, had a session renewed or participated.

#### Scenario: Player signs in without playing

- **WHEN** a player signed in 3 days ago and has never participated
- **THEN** they count as seen in all three windows and as participating in none

#### Scenario: Player participated within a window

- **WHEN** a player's latest prediction was saved 20 days ago and they have no later activity
- **THEN** they count as seen and participating for 30 and 90 days, and in neither measure for 7 days

#### Scenario: Several actions by one player

- **WHEN** one player saves ten predictions in a window
- **THEN** they count once in that window

### Requirement: Admin accounts are excluded from the audit

Every count, rate, trend and list in the audit SHALL exclude accounts flagged as admin.

#### Scenario: Admin signs in

- **WHEN** an admin account signs in or has historical predictions
- **THEN** no audit figure changes and the admin does not appear in the player list

### Requirement: Activation and return rate are shown with their counts

The activity view SHALL show activation, the share of players who signed up in the last 30 days and have at least one prediction, and return rate, the share of players who signed up more than 30 days ago and were seen in the last 30 days. Each rate MUST be accompanied by its numerator and denominator.

#### Scenario: Some new players have predicted

- **WHEN** 5 players signed up in the last 30 days and 2 of them have a prediction
- **THEN** activation reads 40% and shows 2 of 5

#### Scenario: No eligible players

- **WHEN** no player signed up in the last 30 days
- **THEN** activation shows that there is no data instead of 0%

### Requirement: Six-month activity trend

The activity view SHALL show, for the current calendar month and the five before it in UTC, the number of sign-ups, distinct predicting players and predictions. A month without activity MUST appear with zeros, and the current month MUST be marked as partial.

#### Scenario: Month without activity

- **WHEN** no player signed up or predicted during one of the six months
- **THEN** that month is still listed, with zeros

#### Scenario: Trend read with assistive technology

- **WHEN** an admin reads the trend with a screen reader
- **THEN** every month and value is available as text and does not depend on color or bar size

### Requirement: Players are classified into exclusive segments

Each player SHALL belong to exactly one segment: active when they participated in the last 30 days; otherwise not activated when they have no prediction; otherwise dormant. The view SHALL show the number of players in each segment.

#### Scenario: Recent sign-in after a long break

- **WHEN** a player with 57 predictions signed in 18 days ago but last participated 54 days ago
- **THEN** they are dormant, and their last-seen date shows the recent sign-in

#### Scenario: Account that never predicted

- **WHEN** a player has no prediction and has not participated in the last 30 days
- **THEN** they are not activated

#### Scenario: Segments add up

- **WHEN** the segment counts are shown
- **THEN** their sum equals the total number of players

### Requirement: Player list is browsable and filterable

The activity view SHALL list players most recently seen first, showing display name, segment, sign-up date, last seen, last participation and prediction count. The list MUST be paginated and filterable by segment, with filter and page held in the URL.

#### Scenario: Filter by segment

- **WHEN** an admin selects the dormant filter
- **THEN** only dormant players are listed, the list returns to page 1 and the URL identifies the filter

#### Scenario: Invalid or out-of-range parameters

- **WHEN** the URL has an unknown segment or a page past the end
- **THEN** the unknown segment is ignored and the nearest valid page is shown

#### Scenario: No players in a segment

- **WHEN** the selected segment has no players
- **THEN** an empty state is shown and the other filters stay available

#### Scenario: Narrow viewport

- **WHEN** an admin opens the list on a phone
- **THEN** each player's values are readable with their labels and the page does not scroll horizontally

### Requirement: Audit data is restricted to admins

Audit data SHALL be readable only by a signed-in admin through the admin area. It MUST NOT include email addresses, IP addresses or user agents.

#### Scenario: Non-admin requests the view

- **WHEN** a non-admin or anonymous visitor requests the activity view
- **THEN** no audit data is read or included in the response

#### Scenario: Direct database API call

- **WHEN** an anonymous or signed-in client calls the audit data source directly
- **THEN** the call is denied, including when the caller is an admin using their own session

### Requirement: Unavailable data is not shown as zero

When audit data cannot be read, the activity view SHALL show an error message in place of the audit figures. The recent-activity feed and the other operations tabs MUST remain usable.

#### Scenario: Audit read fails

- **WHEN** the audit data source returns an error
- **THEN** the view states that the audit is unavailable, shows no audit counts, and still shows the feed

### Requirement: Measurement limits are disclosed

The activity view SHALL explain that anonymous visits are not counted and that editing a prediction moves it to the date of the edit, so earlier months can be undercounted. All audit copy MUST be available in every locale the app supports.

#### Scenario: Admin reads the notes

- **WHEN** an admin opens the activity view in any supported locale
- **THEN** both limits are stated next to the figures they affect, in that locale
