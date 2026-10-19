# Mobile store review observations

Mobile cards show native store review state independently of build/upload job receipts. The native Mac observer reads the configured App Store app and Google Play production release through read-only store APIs. It publishes bounded, timestamped states; missing credentials, unsupported responses and transport failures produce unavailable observations. Observations expire after three minutes and never enable release policy.

The store APIs do not provide the full reviewer rejection message used here. An authenticated Pipeline operator can paste that message for a freshly observed rejected version/build. The same-origin API checks the exact observation timestamp and store identity transactionally, records the operator and time, and labels the reason as operator-recorded. It is displayed only while that exact version/build is rejected; a subsequent build or changed review state cannot inherit it. Never infer the reason from a failed upload or render a store message as HTML.

```mermaid
flowchart LR
  Apple[App Store version and selected build] --> Observer[Native read-only observer]
  Play[Play production release lifecycle] --> Observer
  Observer --> State[Fresh exact store observation]
  State --> Card[Mobile review badge]
  Operator[Authorized operator with reviewer message] --> Match[Exact rejected version/build and timestamp]
  State --> Match
  Match --> Receipt[Audited reviewer-message record]
  Receipt --> Card
```

Official API references:
- https://developer.apple.com/documentation/appstoreconnectapi/list_all_app_store_versions_for_an_app
- https://developers.google.com/android-publisher/api-ref/rest/v3/applications.tracks.releases/list

