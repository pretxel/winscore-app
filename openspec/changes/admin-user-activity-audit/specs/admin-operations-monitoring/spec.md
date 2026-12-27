# Spec Delta

## MODIFIED Requirements

### Requirement: User activity signals are surfaced

The operations area SHALL surface user-activity signals derived from existing records: recent signups, predictions, quiz answers, and group joins as an activity feed, plus engagement aggregates (total players, players seen and participating in recent windows as defined by the `admin-user-activity` capability, and email opt-out rates). No new activity table is introduced.

#### Scenario: View the activity feed

- **WHEN** an admin opens the user-activity view
- **THEN** recent signups, predictions, quiz answers, and group joins are shown as a time-ordered feed
- **AND** aggregate tiles show total players, players seen, players participating, and opt-out rates

#### Scenario: Activity reflects only real player data

- **WHEN** activity aggregates are computed
- **THEN** they are derived from `profiles`, `predictions`, `quiz_answers`, `group_members`, `recap_reactions` and sign-in records, and reflect current data without modifying it
