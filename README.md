# Interior review

A small website for showing 3D interiors to clients.

- **Client page** (`/p/your-project`): the client walks through the interior. Each camera you placed in Blender becomes a room button. There is also an Overview (a dollhouse view with the ceiling cut away) and a version history.
- **Live updates**: when you publish a new version, every open client page switches to it within about 5 seconds. Clients don't need to refresh, and they stay where they were standing. They also see your note about what changed.
- **Admin page** (`/admin`): upload a `.glb`, write what changed, and copy the client link. It's protected by a password.

Built with Next.js 15, three.js and Vercel Blob storage.

---

## 1. Put it on Vercel (one time, about 10 minutes)

1. **Push this folder to GitHub.** Create a new empty repository, then run:
   ```bash
   cd interior-review
   git init && git add . && git commit -m "Interior review site"
   git remote add origin https://github.com/YOU/interior-review.git
   git push -u origin main
   ```
2. In Vercel, click **Add New → Project**, import the repository, and click **Deploy**. The first deploy builds, but uploads won't work until you finish steps 3 and 4.
3. **Add storage.** In the project, open **Storage → Create → Blob**, create a store with **Public** access, and connect it to this project. Vercel adds `BLOB_STORE_ID` and `BLOB_WEBHOOK_PUBLIC_KEY` for you (older stores add `BLOB_READ_WRITE_TOKEN` instead; either works).
4. **Set your password.** Open **Settings → Environment Variables** and add `ADMIN_PASSWORD` with a long password that only you know.
5. **Redeploy** (Deployments → ⋯ → Redeploy) so both variables take effect.

If you'd rather skip GitHub, use the CLI: `npm i -g vercel`, then `vercel` in this folder, then do steps 3–5 in the dashboard and run `vercel --prod`.

## 2. Publish a model

1. Open `https://your-site.vercel.app/admin`.
2. Enter your password and the project name (for example, *Sharma villa*), choose the `.glb`, and write what changed.
3. Click **Publish version** and send the client the link shown, such as `/p/sharma-villa`.

Every later upload with the same project name becomes the next version on the same link.

## 3. Exporting from Blender

**File → Export → glTF 2.0**, then:

| Setting | Value |
|---|---|
| Format | glTF Binary (.glb) |
| Include → Cameras | ✅ on (each camera becomes a room button, named after the camera) |
| Include → Punctual Lights | optional (Cycles lighting doesn't carry over, see below) |
| Mesh → Apply Modifiers | ✅ on |
| Data → Compression | ✅ on (Draco; often makes files 5–10× smaller) |

**Cameras:** add one camera per room, at eye height (about 1.6 m), and name each one the way the client should see it: *Living room*, *Kitchen*, *Master bedroom*. Buttons are listed in alphabetical order, so prefix the names (*1 Entrance*, *2 Living room*) if you want a set order. With no cameras, the viewer starts at the middle of the model.

**Lighting:** the web can't run Cycles. For the closest match to your renders, **bake the lighting into the textures** (Cycles → Bake → Combined, onto one texture per object or per room) and export with those. Without baking, the site lights the scene evenly, which shows the materials and layout correctly but looks flatter than a render.

**Size:** aim for under about 50 MB per file. Phones can struggle with more than about 1–2 million triangles or with many 4K textures. Use 2K textures where you can.

## 4. Running it on your computer (optional)

```bash
npm install
vercel link && vercel env pull .env.local   # pulls the Blob settings and ADMIN_PASSWORD
npm run dev
```

## How clients move

| Action | Desktop | Phone / tablet |
|---|---|---|
| Look around | drag | drag |
| Walk | W A S D or arrow keys (Shift = faster), scroll | pinch |
| Jump to a room | room buttons | room buttons |
| See the whole layout | Overview (drag to orbit, scroll to zoom) | Overview |

## Limits to know

- **Free (Hobby) Vercel plan:** Blob includes 1 GB of storage and 10 GB of downloads a month. Each time a client opens a model, they download the whole file, so a 40 MB model opened 250 times uses 10 GB. Polling for updates doesn't use Blob quota because the version list is cached until you publish.
- Only `.glb` files can be uploaded (single-file glTF). A `.gltf` with separate texture files is not accepted.
- Walking has no collision, so clients can walk through walls. The room buttons put them back.
- Anyone with a client link can view that project. Links aren't guessable from the home page, but they aren't password-protected either.
- Old versions stay in Blob storage. You can delete them from the Vercel dashboard (Storage → your store) if you run out of space.
