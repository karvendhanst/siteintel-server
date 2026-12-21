import mongoose from 'mongoose';

const analyticsIpLocationSchema = new mongoose.Schema(
  {
    ip: { type: String, required: true, unique: true },
    provider: { type: String, default: null },
    country: { type: String, default: 'Unknown' },
    countryCode: { type: String, default: null },
    region: { type: String, default: 'Unknown' },
    city: { type: String, default: 'Unknown' },
    lat: { type: Number, default: 0 },
    lng: { type: Number, default: 0 },
    isp: { type: String, default: null },
    ipType: { type: String, default: null },
    isVpn: { type: Boolean, default: false },
    isTor: { type: Boolean, default: false },
    isProxy: { type: Boolean, default: false },
    isDatacenter: { type: Boolean, default: false },
    source: { type: String, default: null },
    resolvedAt: { type: Date, default: Date.now },
  },
  { collection: 'analytics_ip_locations', timestamps: true }
);

const AnalyticsIpLocation =
  mongoose.models.analytics_IpLocation ||
  mongoose.model('analytics_IpLocation', analyticsIpLocationSchema);

export default AnalyticsIpLocation;
