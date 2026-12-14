# Privacy

- Mallard Metrics sets no cookies and does not store IP addresses or full User-Agent
  strings.
- It stores a visitor ID: a keyed hash of site, address and User-Agent. By default it
  changes every day, and the random part of the key is destroyed when the day ends, so old
  IDs cannot be recomputed.
- The ID is pseudonymous, so the GDPR applies to the stored data.
- Country, region and city are stored if you add a location database.
- Nothing is sent to third parties unless you configure a webhook.

Everything else is in [docs/src/privacy-gdpr.md](docs/src/privacy-gdpr.md): the full list of
stored fields, what each privacy setting does and costs, erasure, and what the operator of
an instance has to do. It is not legal advice.
