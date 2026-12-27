// db.js
const mongoose = require('mongoose');

const guildConfigSchema = new mongoose.Schema(
  {
    guildId: { type: String, required: true, unique: true },
    spawnChannelId: { type: String, default: null },
    spawnPingRoleId: { type: String, default: null },
    hasActiveSpawn: { type: Boolean, default: false },
    nextSpawnAt: { type: Number, default: 0 }
  },
  { timestamps: true }
);

const userDexSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, unique: true },
    frijoles: { type: Number, default: 0 },
    tubers: [
      {
        tubersId: { type: String, required: true },
        name: { type: String, required: true },
        rarity: { type: String, default: 'Común' },
        value: { type: Number, default: 25 },
        count: { type: Number, default: 1 }
      }
    ]
  },
  { timestamps: true, suppressReservedKeysWarning: true }
);

const GuildConfig = mongoose.models.GuildConfig || mongoose.model('GuildConfig', guildConfigSchema);
const UserDex = mongoose.models.UserDex || mongoose.model('UserDex', userDexSchema);

async function connectDB(uri) {
  if (!uri) throw new Error('Falta MONGODB_URI en las variables de entorno.');
  mongoose.set('strictQuery', true);
  await mongoose.connect(uri);
  console.log('[DB] Conectado a MongoDB Atlas');
}

async function getOrCreateGuildConfig(guildId) {
  return GuildConfig.findOneAndUpdate(
    { guildId },
    { $setOnInsert: { guildId, spawnPingRoleId: null, hasActiveSpawn: false, nextSpawnAt: 0 } },
    { upsert: true, new: true }
  );
}

async function getOrCreateUser(userId) {
  return UserDex.findOneAndUpdate(
    { userId },
    { $setOnInsert: { userId, frijoles: 0, tubers: [] } },
    { upsert: true, new: true }
  );
}

module.exports = {
  connectDB,
  GuildConfig,
  UserDex,
  getOrCreateGuildConfig,
  getOrCreateUser
};
