import { createApp } from "./app";
import { config } from "./config";

createApp().listen(config.port, () =>
  console.log(
    `Onsite Express API listening on http://localhost:${config.port}`,
  ),
);
