import mongoose from 'mongoose';

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true, unique: true, index: true },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, default: 'owner' },
    status: { type: String, enum: ['active', 'inactive', 'suspend', 'deleted'], default: 'active' },
    emailVerifiedAt: Date,
    lastSeen: { type: Date, default: null },
  },
  {
    collection: 'users',
    timestamps: true,
  }
);

const User = mongoose.models.User || mongoose.model('User', userSchema);
export default User;
