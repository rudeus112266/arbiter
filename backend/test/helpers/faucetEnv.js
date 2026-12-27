// Import after chainEnv.js, before src/: turns the faucet on.
process.env.FAUCET_ENABLED = 'true';
process.env.FAUCET_AMOUNT_USDC = '5';
process.env.FAUCET_DAILY_MAX = '1000';
