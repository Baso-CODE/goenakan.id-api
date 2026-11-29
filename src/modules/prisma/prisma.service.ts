import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import { PrismaClient } from "@prisma/client";
import { injectable, singleton } from "tsyringe";

@singleton()
@injectable()
export class PrismaService extends PrismaClient {
  constructor() {
    const connectionString = process.env.DATABASE_URL;

    if (!connectionString) {
      throw new Error("DATABASE_URL is not defined in .env file");
    }

    const safeConnectionString = PrismaService.withPoolDefaults(connectionString);
    const adapter = new PrismaMariaDb(safeConnectionString);

    super({
      adapter: adapter,
      transactionOptions: {
        maxWait: 15000,
        timeout: 30000,
      },
      log:
        process.env.NODE_ENV === "production"
          ? ["error"]
          : ["warn", "error"],
    });

    this.setupShutdownHandler();
  }

  private static withPoolDefaults(rawUrl: string): string {
    try {
      const url = new URL(rawUrl);
      if (!url.searchParams.has("connectTimeout")) {
        url.searchParams.set("connectTimeout", "15000");
      }
      if (!url.searchParams.has("acquireTimeout")) {
        url.searchParams.set("acquireTimeout", "30000");
      }
      if (!url.searchParams.has("minimumIdle")) {
        url.searchParams.set("minimumIdle", "2");
      }
      if (url.searchParams.get("useSSL") === "false" && !url.searchParams.has("ssl")) {
        url.searchParams.set("ssl", "false");
      }
      return url.toString();
    } catch {
      return rawUrl;
    }
  }

  private setupShutdownHandler() {
    const gracefulShutdown = async (signal: string) => {
      console.log(`\nReceived ${signal}. Disconnecting Prisma...`);
      await this.$disconnect();
      process.exit(0);
    };

    process.on("SIGINT", () => gracefulShutdown("SIGINT"));
    process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
  }
}
