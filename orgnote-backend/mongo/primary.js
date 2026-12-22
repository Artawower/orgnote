// Executed by the MongoDB 5 legacy shell against the local admin database.
if (!db.auth(_getEnv('MONGO_INITDB_ROOT_USERNAME'), _getEnv('MONGO_INITDB_ROOT_PASSWORD'))) quit(1);

const member = _getEnv('ORGNOTE_MONGO_MEMBER') + ':27017';
const status = db.runCommand({ replSetGetStatus: 1 });
if (status.code === 94) { // NotYetInitialized, never reconfigure an existing replica set.
  assert.commandWorked(db.runCommand({
    replSetInitiate: { _id: 'rs0', members: [{ _id: 0, host: member }] },
  }));
  quit(1); // Wait for election before allowing migrations.
}
assert.commandWorked(status);
if (status.set !== 'rs0' || status.members.length !== 1) quit(1);
const primary = status.members[0];
if (!primary.self || primary.name !== member || primary.stateStr !== 'PRIMARY') quit(1);
