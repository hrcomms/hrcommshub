# HR Comms Hub — Netlify version

Everything (the website and the team's shared data) lives on this one Netlify site.
Only people with the team passcode can read or change the data.

## Files
- public/index.html — the hub
- netlify/functions/api.mjs — saves/loads the shared data (Netlify Blobs)
- netlify.toml, package.json — tell Netlify how to build it

## Deploy (one time)
1. Create a free GitHub repository (e.g. "hr-comms-hub") and upload all of these files and folders, keeping the folder structure.
2. In Netlify: Add new project → Import an existing project → GitHub → pick the repository → Deploy.
3. In Netlify: Project configuration → Environment variables → Add a variable:
   Key: TEAM_PASSCODE   Value: (a passcode you choose and give your team)
   Then Deploys → Trigger deploy → Deploy project.
4. Open the site, enter the passcode, choose "Jesse".

## Bring the data over (one time)
1. On the claude.ai hub, as Jesse, scroll to the bottom of the Dashboard → "⬇️ Export all data".
2. On the Netlify hub, as Jesse, bottom of the Dashboard → "📥 Import a backup" → pick that file.

## Updating the site later
Replace public/index.html in the GitHub repository; Netlify republishes automatically in about a minute.
