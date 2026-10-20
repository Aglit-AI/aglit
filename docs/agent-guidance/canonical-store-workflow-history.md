# Canonical store observations in saved workflow history

The Pipeline state wrapper serves saved workflow history without initializing or
forwarding to the retired device engine. Mobile history uses the same canonical
Mac Package CD store accessor as the underlying API state implementation. Once
the report advertises `mobileStores`, empty, stale or unknown canonical values
remain authoritative and never revive an older cloud decision. Legacy stored
observations remain the fallback only before canonical field adoption.

Existing reviewer messages are merged through the shared exact store/version/build
matcher and retain operator provenance. History reads do not query providers,
alter reviewer notes, mutate stored workflow history or authorize publication.
