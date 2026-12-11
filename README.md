# Clear Site Data

A Chrome extension for clearing browser storage for chosen websites.

## Features

- **Site list** allows you to choos ea site to clear with a filter box and per-site checkboxes.
- **Select all** for the current filter.
- **Use current site** adds and selects the active tab’s wesbite.
- **All sites mode** with an **excluded origins** list.

## Install

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select this folder.

## Permissions

| Permission | Why |
| --- | --- |
| `browsingData` | The actual removal of caches, storage, cookies and history. |
| `cookies` + `<all_urls>` | Enumerating websites that have cookies. |
| `history` | Enumerating visited websites, including sites that only keep storage. |
| `storage` | Remembering the mode, data types and exclusions. |
| `tabs` | Reading the active tab’s origin for **Use current site**. |
