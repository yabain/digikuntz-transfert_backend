/* eslint-disable @typescript-eslint/no-unsafe-return */
import { Body, Controller, ForbiddenException, Get, Post, Put, Req, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
import { System } from './system.schema';
import { SystemService } from './system.service';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from '@nestjs/passport';

@ApiTags('system')
@Controller('system')
export class SystemController {
  constructor(private systemService: SystemService) {}

  @Get()
  @ApiOperation({ summary: 'Get all system data' })
  @ApiResponse({ status: 200, description: 'List of system data returned.' })
  async getData(): Promise<System[]> {
    return this.systemService.getData();
  }

  @Post('import')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Import system data (admin only)' })
  @ApiResponse({ status: 201, description: 'System data imported.' })
  @UseGuards(AuthGuard('jwt'))
  async import(@Req() req): Promise<any> {
    if (req.user.isAdmin !== true) throw new ForbiddenException('Admin privileges required');
    return this.systemService.import();
  }

  @Get('systemData')
  @ApiOperation({ summary: 'Get system data' })
  @ApiResponse({ status: 200, description: 'List of system data returned.' })
  async getSystemData(): Promise<System[]> {
    return this.systemService.getData();
  }

  @Put('update-data')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update system configuration data (admin only)' })
  @ApiBody({
    schema: {
      example: {
        invoiceTaxes: 5,
        maintenanceMode: false,
      },
    },
  })
  @ApiResponse({
    status: 200,
    description: 'System data updated.',
    schema: { example: { invoiceTaxes: 5, maintenanceMode: false } },
  })
  @ApiResponse({ status: 401, description: 'Authentication required.' })
  @ApiResponse({ status: 403, description: 'Admin privileges required.' })
  @UseGuards(AuthGuard('jwt'))
  @UsePipes(ValidationPipe)
  async updateItems(@Body() systemData: any, @Req() req): Promise<any> {
    if (req.user.isAdmin !== true) throw new ForbiddenException('Admin privileges required');
    return this.systemService.updateData(systemData);
  }

  // ===== Security settings =====

  @Get('security')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get security settings (admin only)' })
  @ApiResponse({ status: 200, description: 'Security settings returned.' })
  @UseGuards(AuthGuard('jwt'))
  async getSecuritySettings(@Req() req): Promise<any> {
    if (req.user.isAdmin !== true) throw new ForbiddenException('Admin privileges required');
    return this.systemService.getSecuritySettings();
  }

  @Get('security/public')
  @ApiOperation({ summary: 'Get public security settings (for login page)' })
  @ApiResponse({ status: 200, description: 'Public security settings returned.' })
  async getPublicSecuritySettings(): Promise<any> {
    return this.systemService.getPublicSecuritySettings();
  }

  @Put('security')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update security settings (admin only)' })
  @ApiBody({
    schema: {
      example: {
        twoFactorEnabled: false,
        googleLoginEnabled: true,
        googleClientId: '123456789.apps.googleusercontent.com',
      },
    },
  })
  @ApiResponse({ status: 200, description: 'Security settings updated.' })
  @ApiResponse({ status: 401, description: 'Authentication required.' })
  @ApiResponse({ status: 403, description: 'Admin privileges required.' })
  @UseGuards(AuthGuard('jwt'))
  @UsePipes(ValidationPipe)
  async updateSecuritySettings(@Body() data: any, @Req() req): Promise<any> {
    if (req.user.isAdmin !== true) throw new ForbiddenException('Admin privileges required');
    return this.systemService.updateSecuritySettings(data);
  }

  // ===== Direct-charge config =====

  @Get('direct-charge-config')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get default payin methods per currency for direct-charge (admin only)' })
  @ApiResponse({ status: 200, description: 'Direct-charge config returned.' })
  @UseGuards(AuthGuard('jwt'))
  async getDirectChargeConfig(@Req() req): Promise<any> {
    if (req.user.isAdmin !== true) throw new ForbiddenException('Admin privileges required');
    return this.systemService.getDirectChargePayinMethods();
  }

  @Put('direct-charge-config')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Set default payin method per currency+operator for direct-charge (admin only)' })
  @ApiBody({
    schema: {
      example: [
        { currency: 'XAF', operator: 'ORANGEMONEY', paymentMethodId: '664f1a2b3c4d5e6f7a8b9c0d' },
        { currency: 'XAF', operator: 'MTN', paymentMethodId: '664f1a2b3c4d5e6f7a8b9c0e' },
      ],
    },
  })
  @ApiResponse({ status: 200, description: 'Direct-charge config updated.' })
  @ApiResponse({ status: 401, description: 'Authentication required.' })
  @ApiResponse({ status: 403, description: 'Admin privileges required.' })
  @UseGuards(AuthGuard('jwt'))
  @UsePipes(ValidationPipe)
  async updateDirectChargeConfig(
    @Body() data: { currency: string; operator: string; paymentMethodId: string }[],
    @Req() req,
  ): Promise<any> {
    if (req.user.isAdmin !== true) throw new ForbiddenException('Admin privileges required');
    return this.systemService.updateDirectChargePayinMethods(data);
  }
}
