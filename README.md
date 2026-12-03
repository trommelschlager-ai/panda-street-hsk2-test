# Panda Street HSK2 test site

This repository publishes Lesson 1 from the `feature/street-hsk2-coffee-pilot-20261130`
branch of `trommelschlager-ai/chinese-coach-pwa`. The main Panda Go Pages site
continues to publish independently from that repository's `main`.

In this test repository, set **Settings → Pages → Build and deployment → Source**
to **GitHub Actions**. Run **Publish Panda Street HSK2 test lesson** from the
Actions tab for an immediate publication. The scheduled job checks for updates
twice per hour and skips deployment when the published commit already matches.

The workflow checks the deployed version, page, cover art and original MP3, then
runs the existing Street HSK2 browser suite against the deployed URL.
