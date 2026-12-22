import cors from 'cors';
import express from 'express';
import { config, llmEnabled } from './config.js';
import { router } from './routes.js';

const app = express();
app.use(cors());
app.use(express.json({ limit: '5mb' }));
app.use('/api', router);

app.listen(config.port, () => {
  console.log(`QA Platform backend on http://localhost:${config.port}`);
  console.log(`LLM: ${llmEnabled ? 'Claude API' : 'mock mode (set ANTHROPIC_API_KEY in .env)'}`);
});
