import { NestFactory } from "@nestjs/core";
import { AppModule } from "../modules/app.module";
import { DepartmentsService } from "../modules/departments/departments.service";

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ["error", "warn"] });

  try {
    const departments = app.get(DepartmentsService);
    const result = await departments.backfillRepositoryFolders();
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await app.close();
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
