# Putting S1 online (AWS, Sydney)

Sam does every step in the AWS console. Claude never has access to the AWS account.

## What gets created

| Thing | What it is | Protection |
|---|---|---|
| Server | One small machine running the web server and the S1 API | No SSH. Only web ports open. Managed through Systems Manager |
| Database | Managed PostgreSQL 17 | Private network with no internet access. Encrypted. Daily backups (1 day on the Free plan, 7 days once on Paid). Delete-protected |
| Encryption key | AWS KMS key for Initial Call notes | Never leaves AWS. Rotated yearly. Every use is logged by AWS |
| Release bucket | Private storage for release packages | Not public. HTTPS only. Versioned |
| S1-Deploy | The command that installs a release | Verifies the package's checksum before installing |

Cost: about US$36 a month before credits (server ~$8, database ~$21, fixed address ~$4, key $1, secrets ~$1, storage ~$1).

## First launch

1. **Create the stack.** CloudFormation → Create stack → Upload a template file → `infra/s1-stack.json`. Name it `s1`. Keep the defaults. On the options page, under **Stack failure options**, choose **Delete all newly created resources** (so a failed attempt leaves nothing behind). Submit. It takes about 15 minutes, mostly the database.
2. **Note the outputs** (Outputs tab): `ServerAddress`, `ReleaseBucket`, `ServerId`.
3. **Point the domain** (GoDaddy → DNS):
   - Remove the Google Sites records for `@` and `www`.
   - Add an **A** record: name `@`, value = `ServerAddress`.
   - Add an **A** record: name `www`, value = `ServerAddress`.
4. **Add the Google sign-in settings.** Systems Manager → Parameter Store → Create parameter, three times, each of type **SecureString**:
   - `/s1/prod/GOOGLE_CLIENT_ID`
   - `/s1/prod/GOOGLE_CLIENT_SECRET`
   - `/s1/prod/ALLOWED_EMAILS`

   Copy the values from the `.env` file on the Mac. They never pass through Claude.
5. **Upload the release.** S3 → the `ReleaseBucket` → Upload → the `release/s1-….tar.gz` file.
6. **Install it.** Systems Manager → Run Command → Run command → search `S1-Deploy` → fill in `Release` (the file name) and `Sha256` (printed when the release was built) → choose the S1 server → Run. The output ends with "S1 … is live".
7. **Sign in** at https://brokersam.com.au.
8. **Before importing real data:**
   - Upgrade the AWS account to the Paid plan (settings.aws.com → Billing → Upgrade), so S1 can't be switched off when credits run out. Set a spend limit.
   - Raise database backups to 7 days: CloudFormation → stack `s1` → Update → Use existing template → set **BackupDays** to `7` → Submit.

## Every later release

**Two clicks (once switched on):** Sam runs `git push`, then on GitHub opens **Actions → Release → Run workflow**. GitHub builds the release, uploads it and runs S1-Deploy, then shows a green tick or a red cross. A push alone releases nothing: the release starts only from that button, which needs Sam signed in to GitHub. The key on the Mac can't press it, and neither can Claude.

How it's wired:
- `infra/s1-github.json` is a second, separate stack (`s1-github`). It lets AWS trust short-lived statements from GitHub for the main branch of `SWAY64/s1` only, and grants a 30-minute permission that can add a release file and start S1-Deploy. Nothing else: not the database, the secrets or the encryption key. No keys are stored on GitHub or the Mac.
- `.github/workflows/release.yml` holds the steps. Its `ROLE_ARN` line is the stack's `DeployRole` output; while that line is empty, the button releases nothing.
- **To switch it off:** delete the `s1-github` stack in CloudFormation. Manual releases below still work.

**By hand (always available):**
1. Claude builds a release (`npm run release`) and gives the file name and SHA-256.
2. Sam uploads the file to the release bucket (step 5) and runs S1-Deploy (step 6).

## Before ANY update to the main `s1` stack

The server's image setting follows "the latest Amazon Linux". CloudFormation re-reads that on every update of the `s1` stack, so once Amazon publishes a newer image (every few weeks), **an update would replace the server**: S1 goes offline until the release is installed again (the database and its data are not affected).

Until the image is pinned: on the update's review page, check the change preview. If **Server** is listed with Replacement = True, cancel. To pin it: read the server's AMI ID (EC2 → Instances → s1-server → Details), make `Ami` a plain setting with that value in `infra/build-stack.mjs`, and update with it.

This applies to step 8 above (raising BackupDays), which is why it hasn't been done casually.

If a new release fails its health check, the server switches back to the previous one by itself.

## If something goes wrong

- **The stack fails to create:** CloudFormation rolls everything back. The Events tab shows which resource failed and why. Delete the failed stack before trying again (a stack in ROLLBACK_COMPLETE can't be reused).
- **Known Free plan limit:** database backups above 1 day are refused ("backup retention period exceeds the maximum available to free tier customers"). That's why BackupDays starts at 1.
- **S1-Deploy stops with "Parameter Store entries are missing":** do step 4, then run it again.
- **The certificate isn't issued:** the domain isn't pointing at the server yet. Check step 3, wait a few minutes, and run S1-Deploy again.
- **To look at the server:** Systems Manager → Session Manager → Start session. Logs: `journalctl -u s1-api -n 100` and `journalctl -u caddy -n 100`.
