import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  Inject,
  NotFoundException,
  Param,
  Post,
  UnauthorizedException,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { MockEmailIngestionAdapter, type NormalizedInboundEmail } from "@businessos/integrations";
import { ERROR_CODES, PERMISSIONS } from "@businessos/shared";
import { Prisma } from "@prisma/client";
import crypto from "node:crypto";
import { z } from "zod";
import { AuditService } from "../common/audit.service.js";
import type { AuthenticatedPrincipal } from "../common/auth.types.js";
import { CurrentPrincipal, PublicRoute, RequirePermissions, RequireTenantScope } from "../common/decorators.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { QueueService } from "../queue/queue.service.js";
import { LocalPrivateStorageService } from "../storage/local-storage.service.js";

const connectGmailSchema = z.object({
  accountEmail: z.string().email().max(160),
  forwardingAddress: z.string().email().max(160).optional(),
  allowedSenders: z.array(z.string().email()).default([]),
});

const syncGmailSchema = z.object({
  targetCursor: z.string().max(120).optional(),
  syntheticMessages: z
    .array(
      z.object({
        externalMessageId: z.string().min(2).max(160),
        fromAddress: z.string().email(),
        toAddress: z.string().email(),
        subject: z.string().max(240).default("(no subject)"),
        bodyHtml: z.string().max(100000).optional(),
        bodyText: z.string().max(100000).optional(),
        receivedAtUtc: z.string().datetime().optional(),
        attachments: z
          .array(
            z.object({
              fileName: z.string().min(1).max(160),
              mimeType: z.string().min(3).max(100).default("application/pdf"),
              contentBase64: z.string().min(1),
            }),
          )
          .default([]),
      }),
    )
    .default([]),
});

const forwardingWebhookSchema = z.object({
  organizationId: z.string().uuid().optional(),
  forwardingAddress: z.string().email().optional(),
  externalMessageId: z.string().min(2).max(160),
  fromAddress: z.string().email(),
  toAddress: z.string().email(),
  subject: z.string().max(240).default("(forwarded document)"),
  bodyHtml: z.string().max(100000).optional(),
  bodyText: z.string().max(100000).optional(),
  receivedAtUtc: z.string().datetime().optional(),
  attachments: z
    .array(
      z.object({
        fileName: z.string().min(1).max(160),
        mimeType: z.string().min(3).max(100).default("application/pdf"),
        contentBase64: z.string().min(1),
      }),
    )
    .min(1),
});

const createSupplierEmailRuleSchema = z.object({
  senderPattern: z.string().min(3).max(160),
  supplierId: z.string().uuid().nullable().optional(),
  locationId: z.string().uuid().nullable().optional(),
  documentType: z.string().min(2).max(64).default("general_document"),
});

function sanitizeEmailBody(rawHtml?: string, rawText?: string): string {
  const source = rawText && rawText.trim().length > 0 ? rawText : rawHtml ?? "";
  return source
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, " ")
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, " ")
    .replace(/on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 12000);
}

function getWebhookSecret(): string {
  const secret = process.env.EMAIL_WEBHOOK_SECRET;
  if (!secret || secret.length < 16) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("EMAIL_WEBHOOK_SECRET must be configured in production");
    }
    return "dev-email-webhook-secret-change-me";
  }
  return secret;
}

export function signWebhookPayload(payloadJson: string): string {
  return `sha256=${crypto.createHmac("sha256", getWebhookSecret()).update(payloadJson).digest("hex")}`;
}

@ApiTags("Email Ingestion Automation")
@Controller("integrations")
export class EmailAutomationController {
  private readonly emailAdapter = new MockEmailIngestionAdapter();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(LocalPrivateStorageService) private readonly storage: LocalPrivateStorageService,
    @Inject(QueueService) private readonly queue: QueueService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  @ApiBearerAuth()
  @RequireTenantScope()
  @RequirePermissions(PERMISSIONS.ORG_READ)
  @Get("email")
  async getEmailOverview(@CurrentPrincipal() principal: AuthenticatedPrincipal) {
    const orgId = principal.organizationId!;
    const [connections, recentMessages, rules] = await Promise.all([
      this.prisma.emailConnection.findMany({
        where: { organizationId: orgId },
        select: {
          id: true,
          organizationId: true,
          connectionType: true,
          accountEmail: true,
          forwardingAddress: true,
          status: true,
          historyCursor: true,
          watchExpiresAt: true,
          lastSyncAt: true,
          lastError: true,
          allowedSenders: true,
          createdAt: true,
          updatedAt: true,
        },
        orderBy: { createdAt: "asc" },
      }),
      this.prisma.emailMessage.findMany({
        where: { organizationId: orgId },
        include: { attachments: true },
        orderBy: { receivedAtUtc: "desc" },
        take: 25,
      }),
      this.prisma.supplierEmailRule.findMany({
        where: { organizationId: orgId, status: "active" },
        orderBy: { createdAt: "asc" },
      }),
    ]);

    return {
      connections,
      recentMessages,
      rules,
      adapterNotice: "Mock/Synthetic Email & Gmail OAuth adapter active unless real credentials are configured.",
    };
  }

  @ApiBearerAuth()
  @RequireTenantScope()
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  @Post("email/rules")
  async createSupplierRule(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = createSupplierEmailRuleSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    const orgId = principal.organizationId!;
    const rule = await this.prisma.supplierEmailRule.create({
      data: {
        organizationId: orgId,
        senderPattern: parsed.data.senderPattern.toLowerCase(),
        supplierId: parsed.data.supplierId ?? null,
        locationId: parsed.data.locationId ?? null,
        documentType: parsed.data.documentType,
      },
    });
    return rule;
  }

  @ApiBearerAuth()
  @RequireTenantScope()
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  @Post("gmail/connect")
  async connectGmail(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = connectGmailSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    const orgId = principal.organizationId!;
    const conn = await this.prisma.emailConnection.create({
      data: {
        organizationId: orgId,
        connectionType: "gmail_oauth",
        accountEmail: parsed.data.accountEmail.toLowerCase(),
        forwardingAddress:
          parsed.data.forwardingAddress?.toLowerCase() ??
          `intake-${orgId.slice(0, 8)}@forwarding.businessos.local`,
        status: "mock_ready",
        historyCursor: "cursor-1000",
        allowedSenders: parsed.data.allowedSenders.map((s) => s.toLowerCase()) as Prisma.InputJsonValue,
        encryptedTokens: {
          mode: "mock_oauth",
          tokenStoredRedacted: true,
        } as Prisma.InputJsonValue,
      },
      select: {
        id: true,
        organizationId: true,
        connectionType: true,
        accountEmail: true,
        forwardingAddress: true,
        status: true,
        historyCursor: true,
        allowedSenders: true,
        createdAt: true,
      },
    });

    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "email.gmail_connected",
      targetType: "email_connection",
      targetId: conn.id,
      correlationId: principal.correlationId,
      metadata: { accountEmail: conn.accountEmail, isMock: true },
    });

    return {
      connection: conn,
      isMock: true,
      message: "Gmail connection initialized in mock_ready mode (no live Google OAuth token used).",
    };
  }

  @ApiBearerAuth()
  @RequireTenantScope()
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  @Post("gmail/:id/disconnect")
  async disconnectGmail(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Param("id") id: string) {
    const orgId = principal.organizationId!;
    const existing = await this.prisma.emailConnection.findFirst({
      where: { id, organizationId: orgId },
    });
    if (!existing) {
      throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Email connection not found" });
    }

    const updated = await this.prisma.emailConnection.update({
      where: { id: existing.id },
      data: {
        status: "disconnected",
        encryptedTokens: Prisma.JsonNull,
        watchExpiresAt: null,
      },
      select: {
        id: true,
        organizationId: true,
        accountEmail: true,
        status: true,
        historyCursor: true,
        updatedAt: true,
      },
    });

    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "email.gmail_disconnected",
      targetType: "email_connection",
      targetId: existing.id,
      correlationId: principal.correlationId,
      metadata: { accountEmail: existing.accountEmail },
    });

    return { connection: updated, message: "Gmail sync stopped and tokens revoked." };
  }

  @ApiBearerAuth()
  @RequireTenantScope()
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  @Post("gmail/:id/sync")
  async syncGmail(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const parsed = syncGmailSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    const orgId = principal.organizationId!;
    const conn = await this.prisma.emailConnection.findFirst({
      where: { id, organizationId: orgId },
    });
    if (!conn) {
      throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Email connection not found" });
    }
    if (conn.status === "disconnected") {
      throw new ConflictException({
        code: "EMAIL_CONNECTION_DISCONNECTED",
        message: "Cannot sync a disconnected Gmail connection",
      });
    }

    const polled = await this.emailAdapter.pollMessages(conn.id, conn.historyCursor);
    const messagesToIngest = parsed.data.syntheticMessages;

    const results: Array<{
      externalMessageId: string;
      deduplicatedMessage: boolean;
      attachmentsProcessed: number;
      deduplicatedDocuments: number;
      createdDocuments: number;
    }> = [];

    for (const msg of messagesToIngest) {
      const outcome = await this.ingestInboundMessage({
        organizationId: orgId,
        emailConnectionId: conn.id,
        actorUserId: principal.userId,
        channel: "gmail_api",
        externalMessageId: msg.externalMessageId,
        fromAddress: msg.fromAddress,
        toAddress: msg.toAddress,
        subject: msg.subject,
        sanitizedBodyText: sanitizeEmailBody(msg.bodyHtml, msg.bodyText),
        receivedAtUtc: msg.receivedAtUtc ? new Date(msg.receivedAtUtc) : new Date(),
        attachments: msg.attachments,
        correlationId: principal.correlationId,
      });
      results.push(outcome);
    }

    const nextCursor = parsed.data.targetCursor ?? polled.nextCursor ?? conn.historyCursor ?? "cursor-1001";
    const updatedConn = await this.prisma.emailConnection.update({
      where: { id: conn.id },
      data: {
        historyCursor: nextCursor,
        lastSyncAt: new Date(),
      },
      select: {
        id: true,
        status: true,
        historyCursor: true,
        lastSyncAt: true,
      },
    });

    // Expose typed check against MockEmailIngestionAdapter contract
    const unusedAdapterSample: NormalizedInboundEmail[] = polled.messages;

    return {
      connection: updatedConn,
      polledAdapterCount: unusedAdapterSample.length,
      ingestedCount: results.length,
      results,
      isMock: this.emailAdapter.isMock,
    };
  }

  @PublicRoute()
  @Post("email/forwarding-webhook")
  async forwardingWebhook(
    @Headers("x-webhook-signature") signatureHeader: string | undefined,
    @Body() body: unknown,
  ) {
    if (!signatureHeader) {
      throw new UnauthorizedException({
        code: ERROR_CODES.AUTH_TOKEN_MISSING,
        message: "Missing x-webhook-signature header",
      });
    }

    const parsed = forwardingWebhookSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }

    const canonicalPayload = JSON.stringify(body);
    const expectedSig = signWebhookPayload(canonicalPayload);
    const providedBuf = Buffer.from(signatureHeader.trim());
    const expectedBuf = Buffer.from(expectedSig);
    if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
      throw new UnauthorizedException({
        code: ERROR_CODES.AUTH_TOKEN_INVALID,
        message: "Invalid forwarding webhook signature",
      });
    }

    const lookupAddr = (parsed.data.forwardingAddress ?? parsed.data.toAddress).toLowerCase();
    const conn = await this.prisma.emailConnection.findFirst({
      where: parsed.data.organizationId
        ? {
            organizationId: parsed.data.organizationId,
            OR: [{ forwardingAddress: lookupAddr }, { accountEmail: lookupAddr }],
          }
        : {
            OR: [{ forwardingAddress: lookupAddr }, { accountEmail: lookupAddr }],
          },
    });

    if (!conn || (parsed.data.organizationId && conn.organizationId !== parsed.data.organizationId)) {
      throw new NotFoundException({
        code: ERROR_CODES.RESOURCE_NOT_FOUND,
        message: "Active forwarding email connection not found",
      });
    }
    if (conn.status === "disconnected") {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN_TENANT_SCOPE,
        message: "Forwarding target connection is disconnected",
      });
    }

    const allowedSenders = Array.isArray(conn.allowedSenders) ? (conn.allowedSenders as string[]) : [];
    const fromLower = parsed.data.fromAddress.toLowerCase();
    if (allowedSenders.length > 0 && !allowedSenders.some((s) => s.toLowerCase() === fromLower)) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN_TENANT_SCOPE,
        message: `Sender ${fromLower} is not in allowedSenders for this tenant connection`,
      });
    }

    // Resolve a deterministic org user id for document attribution
    const orgMembership = await this.prisma.membership.findFirst({
      where: { organizationId: conn.organizationId, status: "active" },
      orderBy: { createdAt: "asc" },
    });
    if (!orgMembership) {
      throw new BadRequestException("Organization has no active member to attribute ingested documents");
    }

    const sanitizedBodyText = sanitizeEmailBody(parsed.data.bodyHtml, parsed.data.bodyText);
    const outcome = await this.ingestInboundMessage({
      organizationId: conn.organizationId,
      emailConnectionId: conn.id,
      actorUserId: orgMembership.userId,
      channel: "email_forwarding",
      externalMessageId: parsed.data.externalMessageId,
      fromAddress: fromLower,
      toAddress: parsed.data.toAddress.toLowerCase(),
      subject: parsed.data.subject,
      sanitizedBodyText,
      receivedAtUtc: parsed.data.receivedAtUtc ? new Date(parsed.data.receivedAtUtc) : new Date(),
      attachments: parsed.data.attachments,
      correlationId: `webhook-${parsed.data.externalMessageId}`,
    });

    return {
      accepted: true,
      organizationId: conn.organizationId,
      sanitizedBodyPreview: sanitizedBodyText.slice(0, 240),
      ...outcome,
    };
  }

  private async ingestInboundMessage(params: {
    organizationId: string;
    emailConnectionId: string;
    actorUserId: string;
    channel: "email_forwarding" | "gmail_api";
    externalMessageId: string;
    fromAddress: string;
    toAddress: string;
    subject: string;
    sanitizedBodyText: string;
    receivedAtUtc: Date;
    attachments: Array<{ fileName: string; mimeType: string; contentBase64: string }>;
    correlationId: string;
  }) {
    const existingMessage = await this.prisma.emailMessage.findUnique({
      where: {
        organizationId_externalMessageId: {
          organizationId: params.organizationId,
          externalMessageId: params.externalMessageId,
        },
      },
      include: { attachments: true },
    });
    if (existingMessage) {
      return {
        externalMessageId: params.externalMessageId,
        deduplicatedMessage: true,
        attachmentsProcessed: existingMessage.attachments.length,
        deduplicatedDocuments: existingMessage.attachments.length,
        createdDocuments: 0,
      };
    }

    const rules = await this.prisma.supplierEmailRule.findMany({
      where: { organizationId: params.organizationId, status: "active" },
    });
    const matchedRule = rules.find((r) => params.fromAddress.includes(r.senderPattern.toLowerCase()));

    const messageRecord = await this.prisma.emailMessage.create({
      data: {
        organizationId: params.organizationId,
        emailConnectionId: params.emailConnectionId,
        externalMessageId: params.externalMessageId,
        channel: params.channel,
        fromAddress: params.fromAddress,
        toAddress: params.toAddress,
        subject: params.subject,
        sanitizedBodyText: params.sanitizedBodyText,
        receivedAtUtc: params.receivedAtUtc,
      },
    });

    let deduplicatedDocuments = 0;
    let createdDocuments = 0;

    for (const att of params.attachments) {
      const bytes = Buffer.from(att.contentBase64, "base64");
      const sha256Hash = crypto.createHash("sha256").update(bytes).digest("hex");

      // Match manual upload deduplication by SHA-256 hash inside the same tenant
      const duplicateVersion = await this.prisma.documentVersion.findFirst({
        where: { organizationId: params.organizationId, sha256Hash },
      });

      if (duplicateVersion) {
        deduplicatedDocuments += 1;
        await this.prisma.emailAttachment.create({
          data: {
            organizationId: params.organizationId,
            emailMessageId: messageRecord.id,
            documentVersionId: duplicateVersion.id,
            fileName: att.fileName,
            mimeType: att.mimeType,
            sizeBytes: bytes.byteLength,
            sha256Hash,
          },
        });
        continue;
      }

      const docId = crypto.randomUUID();
      const stored = await this.storage.putObject({
        organizationId: params.organizationId,
        documentId: docId,
        versionNumber: 1,
        fileName: att.fileName,
        bytes,
      });

      const docType =
        matchedRule?.documentType ??
        (att.fileName.toLowerCase().includes("bol") || params.subject.toLowerCase().includes("bol")
          ? "fuel_delivery"
          : "general_document");

      const created = await this.prisma.$transaction(async (tx) => {
        const doc = await tx.document.create({
          data: {
            id: docId,
            organizationId: params.organizationId,
            uploadedByUserId: params.actorUserId,
            documentType: docType,
            title: `${params.subject} - ${att.fileName}`.slice(0, 200),
            issuer: params.fromAddress,
            status: "draft",
            scopeType: matchedRule?.locationId ? "locations" : "organization",
          },
        });

        if (matchedRule?.locationId) {
          await tx.documentLocation.create({
            data: {
              organizationId: params.organizationId,
              documentId: doc.id,
              locationId: matchedRule.locationId,
            },
          });
        }

        const version = await tx.documentVersion.create({
          data: {
            organizationId: params.organizationId,
            documentId: doc.id,
            versionNumber: 1,
            storageKey: stored.storageKey,
            fileName: att.fileName,
            mimeType: att.mimeType,
            sizeBytes: stored.sizeBytes,
            sha256Hash: stored.sha256Hash,
            sourceChannel: params.channel,
            externalSourceId: params.externalMessageId,
            createdByUserId: params.actorUserId,
          },
        });

        await tx.emailAttachment.create({
          data: {
            organizationId: params.organizationId,
            emailMessageId: messageRecord.id,
            documentVersionId: version.id,
            fileName: att.fileName,
            mimeType: att.mimeType,
            sizeBytes: stored.sizeBytes,
            sha256Hash: stored.sha256Hash,
          },
        });

        return { doc, version };
      });

      const readableText = [
        params.subject,
        params.sanitizedBodyText,
        bytes.toString("utf8").replace(/[^\x20-\x7E\r\n]/g, " "),
      ]
        .join("\n")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 12000);

      await this.queue.enqueueDocumentProcessing({
        organizationId: params.organizationId,
        documentVersionId: created.version.id,
        jobType: "document.extract",
        idempotencyKey: `doc-extract-${created.version.id}`,
        payload: {
          documentId: created.doc.id,
          documentVersionId: created.version.id,
          fileName: att.fileName,
          mimeType: att.mimeType,
          sourceChannel: params.channel,
          textContent: readableText,
        },
      });

      createdDocuments += 1;
    }

    await this.audit.record({
      organizationId: params.organizationId,
      actorUserId: params.actorUserId,
      action: "email.message_ingested",
      targetType: "email_message",
      targetId: messageRecord.id,
      correlationId: params.correlationId,
      metadata: {
        externalMessageId: params.externalMessageId,
        channel: params.channel,
        createdDocuments,
        deduplicatedDocuments,
      },
    });

    return {
      externalMessageId: params.externalMessageId,
      deduplicatedMessage: false,
      attachmentsProcessed: params.attachments.length,
      deduplicatedDocuments,
      createdDocuments,
    };
  }
}
