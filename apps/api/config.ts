import dotenv from 'dotenv';
import { resolve } from 'node:path';
import ffmpeg from 'ffmpeg-static';
dotenv.config({ path: ['.env', 'Stria.env'], quiet: true });
export const config = {
  port: Number(process.env.PORT ?? 4310),
  host: process.env.HOST ?? '127.0.0.1',
  database:
    process.env.DATABASE_URL ?? 'postgres://stria:local-development-only@127.0.0.1:55432/stria',
  solscan: process.env.SOLSCAN_API_KEY ?? '',
  coinGeckoKey: process.env.COINGECKO_API_KEY?.trim() ?? '',
  coinGeckoPlan: process.env.COINGECKO_API_PLAN?.trim().toLowerCase() || 'pro',
  helius: process.env.HELIUS_API_KEY ?? '',
  rpc:
    process.env.SOLANA_RPC_URL ||
    (process.env.HELIUS_API_KEY
      ? `https://mainnet.helius-rpc.com/?api-key=${process.env.HELIUS_API_KEY}`
      : 'https://api.mainnet-beta.solana.com'),
  publicUrl: process.env.PUBLIC_URL ?? 'http://localhost:4310',
  guestAccess: process.env.STRIA_GUEST_ACCESS === 'true',
  password: process.env.STRIA_PASSWORD ?? '',
  data: resolve('.stria'),
  ffmpeg: process.env.FFMPEG_PATH || ffmpeg || 'ffmpeg',
};
