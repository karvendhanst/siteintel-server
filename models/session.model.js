import mongoose from 'mongoose';

const sessionSchema = new mongoose.Schema(
  {
    token: { type: String, required: true, unique: true, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, required: true, ref: 'User', index: true },
    expiresAt: { type: Date, required: true, index: true },
  },
  {
    collection: 'auth_sessions',
    timestamps: true,
  }
);

export const AuthSession =
  mongoose.models.AuthSession || mongoose.model('AuthSession', sessionSchema);
export default AuthSession;
