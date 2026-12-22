import {
  Controller,
  Get,
  Query,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { InjectModel } from '@nestjs/mongoose';
import type mongoose from 'mongoose';
import { EasyTransactService } from './easy-transact.service';
import { Gateway } from 'src/gateway/gateway.schema';
import { CryptService } from 'src/dev/crypt.service';

@ApiTags('easy-transact')
@Controller('easy-transact')
export class EasyTransactController {
  constructor(
    private readonly service: EasyTransactService,
    @InjectModel(Gateway.name) private readonly gatewayModel: mongoose.Model<Gateway>,
    private readonly cryptService: CryptService,
  ) {}

  private async loadCredentials(gatewayId?: string): Promise<void> {
    let gateway: any = null;
    if (gatewayId) {
      gateway = await this.gatewayModel.findById(gatewayId).exec();
    }
    if (!gateway) {
      gateway = await this.gatewayModel.findOne({ type: 'easy_transact', isActive: true }).exec();
    }
    if (!gateway) throw new NotFoundException('No active EasyTransact gateway found');

    let creds: Record<string, any> = {};
    try {
      const decrypted = this.cryptService.decryptWithPassphrase(gateway.credentials);
      creds = JSON.parse(decrypted);
    } catch {
      creds = {};
    }

    this.service.setCredentials(creds);
  }

  @Get('balance')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'EasyTransact partner wallet balance (admin only)' })
  @ApiQuery({ name: 'gatewayId', required: false, description: 'Optional gateway ID to use specific credentials' })
  @ApiResponse({ status: 200, description: 'Balance returned.' })
  @ApiResponse({ status: 401, description: 'Authentication required.' })
  @ApiResponse({ status: 403, description: 'Admin privileges required.' })
  @UseGuards(AuthGuard('jwt'))
  @UsePipes(ValidationPipe)
  async getBalance(@Req() req, @Query('gatewayId') gatewayId?: string) {
    if (!req.user?.isAdmin) {
      throw new ForbiddenException('Unauthorised');
    }
    await this.loadCredentials(gatewayId);
    return this.service.getWalletBalance();
  }
}