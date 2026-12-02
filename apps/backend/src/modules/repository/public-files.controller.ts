import { Controller, Get, Param, Res } from "@nestjs/common";
import type { FastifyReply } from "fastify";
import { RepositoryService } from "./repository.service";

@Controller("public/files")
export class PublicFilesController {
  constructor(private readonly repository: RepositoryService) {}

  @Get(":token")
  async download(@Param("token") token: string, @Res() reply: FastifyReply) {
    // Also apply these on rejected/expired links so shared URLs are never cached.
    reply.header("Cache-Control", "no-store");
    reply.header("Referrer-Policy", "no-referrer");
    reply.header("X-Robots-Tag", "noindex, nofollow, noarchive");
    const file = await this.repository.preparePublicDownload(token);
    reply.header("Content-Type", "application/octet-stream");
    reply.header("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(file.fileName)}`);
    return reply.send(file.stream);
  }
}
