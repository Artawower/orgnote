# Single-member MongoDB rollout

Compose uses one authenticated MongoDB 5.0.9 process per environment, with replica set `rs0`.
This enables multi-document transactions, not redundancy. The deployed database and MinIO
volume names are unchanged. No file history is backfilled by this step.

## Before the first deployment

1. Run `sh mongo/smoke.sh` on a Docker host. It uses disposable volumes and fake data.
   Test local, then dev, before production. Schedule downtime: the **first Compose up**
   with this change converts the database, including when run by CD.
2. Stop backend writers and confirm the mounted `/data/db` volume is the expected one.
   Take a consistent backup (e.g. a cold volume snapshot after clean shutdown), preserve
   the matching object storage and credentials, and verify a restore on an isolated host.
   Check disk space for the oplog. Never run `down -v` during the upgrade.
3. Use the existing Compose project, environment file and MongoDB admin credentials.
   Do not rotate credentials or rename the member during conversion. The official image
   creates users **only** on empty volumes. If a replica set already exists, verify the
   configured name and hostname first. These scripts never reconfigure a set.
4. Only after verifying dev, the smoke test and the backup restore, set the GitHub
   **environment variable** `ORGNOTE_RS0_ROLLOUT_APPROVED` to `true` under the
   `deploy` environment. The shared workflow fails before uploading backend files
   until approved, including backend redeploys triggered by client releases. Re-run
   only the intended deployment. Leave the flag enabled after successful conversion
   for subsequent releases. Manual Compose and Just commands bypass this CI gate.

## Start and verify

Run the usual local, dev or prod recipe. The wrapper generates a private key once in
`/data/db/.orgnote-replica-key`. Keep it secret and include it in volume backups.
The authenticated probe initializes only an uninitialized set and waits for the expected
single primary. Compose starts the backend and its migrations only after that check.
Host-side tools connecting to the local published port may need `directConnection=true`
because `orgnote-mongo-local` is a Docker DNS name. Container clients use normal discovery.

For example, check dev before reopening traffic:

```sh
docker inspect --format '{{.State.Health.Status}}' orgnote-mongo-dev
docker exec orgnote-mongo-dev mongo --quiet --norc --host 127.0.0.1 admin /opt/orgnote/primary.js
```

Expect `healthy` and exit status 0. Check the existing metadata count and a known file read
against the pre-deployment baseline. If unhealthy, verify credentials, disk space, key
permissions, volume identity and member DNS. Do not force reconfiguration or delete data.

## Rollback

Keep traffic stopped. For an application-only rollback, keep the working replica set and
roll back just the backend if its schema is compatible. To revert the database conversion
before accepting new writes, stop MongoDB, preserve the failed volume for diagnosis and
restore the verified pre-upgrade snapshot with the previous standalone configuration.
After accepting writes, reconcile them before restoring any snapshot. A single member
has no failover; maintain independent backups.
