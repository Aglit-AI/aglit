Bundled company logo assets for generated public API workspace metadata.

Put vanity/workspace logos under:

```
company-assets/<vanity-subdomain>/company-logo.<png|svg|ico|jpg|webp>
```

The public API bootstrap generator prefers these files over external favicon URLs, and
`copy-chat-dist.cjs` copies them into `chat-dist/assets/company-assets/...` so vanity
URLs and the workspace app resolve logos from the public API asset bundle.
