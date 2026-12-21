import mongoose from 'mongoose';

const connectDB = async () => {
  const uri = process.env.MONGO_URL || process.env.MONGODB_URL || process.env.MONGODB_URI;
  if (!uri) {
    console.error('[site-audit-worker] MONGO_URL is missing from environment variables.');
    process.exit(1);
  }
  try {
    const conn = await mongoose.connect(uri);
    console.log(`[site-audit-worker] MongoDB Connected: ${conn.connection.host}`);
  } catch (error) {
    console.error('[site-audit-worker] Database connection failed:', error.message);
    process.exit(1);
  }
};

export default connectDB;
