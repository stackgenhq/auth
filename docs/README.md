# StackGen Auth developer site

This directory is the complete static site published at
<https://stackgenhq.github.io/auth/>. It uses plain HTML and CSS, the same
approach and stylesheet as `stackgenhq/cce-action`: there is no site generator,
package install, external font or client-side JavaScript to maintain.

## Preview locally

From the repository root:

```bash
python3 -m http.server 8000 --directory docs
```

Open <http://localhost:8000>.

## Update the site

- Edit `index.html` for content and `assets/styles.css` for presentation.
- Keep `index.md` as the plain Markdown equivalent for agents and readers who
  prefer text. `llms.txt` is a short, curated index, not a copy of the site.
- The inputs, outputs and troubleshooting tables repeat the root `README.md`.
  When `action.yml` changes, update `README.md`, `index.html` and `index.md`
  together.
- Link to <https://docs.stackgen.com/> for StackGen-side setup rather than
  documenting the StackGen UI here.

A push to `main` that changes this directory runs
`.github/workflows/pages.yml`, which uploads `docs/` and deploys it with GitHub
Pages. The workflow can also be run manually from the Actions tab.
