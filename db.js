const mongoose = require('mongoose');
const path = require('path');
const fs = require('fs');

const dataPath = path.join(__dirname, 'data.json');
const hasCatalog = fs.existsSync(dataPath);

const playerSchema = new mongoose.Schema(
  {
    discordId: { type: String, required: true, unique: true, index: true },
    frijoles: { type: Number, default: 0 },
    coleccion: { type: [String], default: [] },
  },
  { timestamps: true }
);

const Player = mongoose.models.Player || mongoose.model('Player', playerSchema);

async function connectDB() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error('Falta MONGODB_URI en variables de entorno');
  }
  if (mongoose.connection.readyState === 1) return mongoose.connection;

  await mongoose.connect(uri);
  console.log('[DB] Conectado a MongoDB Atlas');
  return mongoose.connection;
}

async function getOrCreatePlayer(discordId) {
  return Player.findOneAndUpdate(
    { discordId },
    { $setOnInsert: { discordId, frijoles: 0, coleccion: [] } },
    { upsert: true, new: true }
  );
}

async function addFrijoles(discordId, cantidad) {
  return Player.findOneAndUpdate(
    { discordId },
    { $inc: { frijoles: cantidad } },
    { upsert: true, new: true }
  );
}

async function addCharacterToCollection(discordId, charId) {
  return Player.findOneAndUpdate(
    { discordId },
    { $addToSet: { coleccion: charId } },
    { upsert: true, new: true }
  );
}

module.exports = {
  hasCatalog,
  connectDB,
  Player,
  getOrCreatePlayer,
  addFrijoles,
  addCharacterToCollection,
};
