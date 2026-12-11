import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import connectDB from './config/db.js';
import User from './models/User.js';

dotenv.config();

const seed = async () => {
  await connectDB();

  const adminEmail = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase();
  const adminPassword = process.env.SEED_ADMIN_PASSWORD;
  if (!adminEmail || !adminPassword || adminPassword.length < 12) {
    throw new Error('Set SEED_ADMIN_EMAIL and a SEED_ADMIN_PASSWORD of at least 12 characters in backend/.env before seeding.');
  }

  const adminExists = await User.findOne({ email: adminEmail });
  if (!adminExists) {
    await User.create({
      fullName: 'Platform Admin',
      email: adminEmail,
      password: await bcrypt.hash(adminPassword, 12),
      role: 'admin',
      phone: '9999999999',
      emailVerifiedAt: new Date(),
    });
    console.log('Seed created: administrator');
  } else {
    console.log('Administrator already exists; no data was changed.');
  }

  await mongoose.disconnect();
};

seed().catch((error) => {
  console.error('Seed error:', error);
  process.exit(1);
});
