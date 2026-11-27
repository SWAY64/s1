// Generates infra/s1-stack.json: the AWS CloudFormation template that creates
// everything S1 runs on, in Sydney. Sam loads that file in the AWS console;
// Claude never has access to the AWS account.
//
// What it creates (lean, about US$36 a month before credits):
//   - a private network; the database sits in a part with no internet access
//   - one small server (web server + S1 API), no SSH: managed through Systems Manager
//   - a managed PostgreSQL database: encrypted, backed up daily (1 day on the Free plan, 7 on Paid), delete-protected
//   - the encryption key for Initial Call notes (AWS KMS, rotated yearly)
//   - a private bucket for release packages, and the "S1-Deploy" command
//
// Run:  node infra/build-stack.mjs
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const Ref = (r) => ({ Ref: r });
const GetAtt = (r, a) => ({ 'Fn::GetAtt': [r, a] });
const Sub = (s, vars) => ({ 'Fn::Sub': vars ? [s, vars] : s });
const tags = (name) => [{ Key: 'Name', Value: name }, { Key: 'app', Value: 's1' }];
const az = (i) => ({ 'Fn::Select': [i, { 'Fn::GetAZs': '' }] });

// Caddy web server: pinned version, checked against its published SHA-512 before it is installed.
const CADDY_VERSION = '2.11.9';
const CADDY_SHA512 = '9e5e76d7888542924de2c25353ae87c5f77e2a22c5b1198633cae13688922282e05383d142599205c88d8d80eee5e967d291214d7abce4835329a191b20dd6e0';

// First-boot script for the server. In Fn::Sub, ${Name} is filled in by
// CloudFormation, so shell variables here are written without braces.
const userData = `#!/bin/bash
set -euxo pipefail
exec > >(tee /var/log/s1-setup.log) 2>&1

dnf install -y nodejs22 tar gzip
alternatives --set node /usr/bin/node-22 || true
node --version

cd /tmp
curl -fsSL -o caddy.tar.gz https://github.com/caddyserver/caddy/releases/download/v${CADDY_VERSION}/caddy_${CADDY_VERSION}_linux_arm64.tar.gz
echo "${CADDY_SHA512}  caddy.tar.gz" | sha512sum -c -
tar -xzf caddy.tar.gz caddy
install -m 0755 caddy /usr/local/bin/caddy
rm -f caddy caddy.tar.gz

id caddy >/dev/null 2>&1 || useradd --system --home-dir /var/lib/caddy --create-home --shell /sbin/nologin caddy
id s1 >/dev/null 2>&1 || useradd --system --home-dir /opt/s1 --no-create-home --shell /sbin/nologin s1
install -d -m 0755 /opt/s1 /opt/s1/releases /etc/caddy
install -d -m 0750 -o root -g s1 /etc/s1

curl -fsSL -o /etc/s1/rds-ca.pem https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
chown root:s1 /etc/s1/rds-ca.pem
chmod 0640 /etc/s1/rds-ca.pem

cat > /etc/s1/stack.env <<'EOF'
S1_DOMAIN=\${DomainName}
S1_PARAM_PREFIX=/s1/prod
S1_DB_SECRET_ARN=\${DbSecretArn}
S1_DB_HOST=\${DbHost}
S1_DB_NAME=s1
S1_KMS_KEY_ID=\${NotesKey}
AWS_REGION=\${AWS::Region}
AWS_DEFAULT_REGION=\${AWS::Region}
EOF
chmod 0600 /etc/s1/stack.env

cat > /etc/systemd/system/caddy.service <<'EOF'
[Unit]
Description=Caddy web server (S1)
After=network-online.target
Wants=network-online.target

[Service]
Type=notify
User=caddy
Group=caddy
ExecStart=/usr/local/bin/caddy run --environ --config /etc/caddy/Caddyfile
ExecReload=/usr/local/bin/caddy reload --config /etc/caddy/Caddyfile --force
TimeoutStopSec=5s
LimitNOFILE=1048576
PrivateTmp=true
ProtectSystem=full
ProtectHome=true
NoNewPrivileges=true
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
Restart=on-failure

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
echo "S1 server base setup finished"
`;

const template = {
  AWSTemplateFormatVersion: '2010-09-09',
  Description: 'S1 CRM: server, database, encryption key and release bucket (Sydney). Lean single-server setup.',
  Parameters: {
    DomainName: { Type: 'String', Default: 'brokersam.com.au', AllowedPattern: '^[a-z0-9.-]+$', Description: 'The web address S1 is served on (without www).' },
    InstanceType: { Type: 'String', Default: 't4g.micro', AllowedValues: ['t4g.micro', 't4g.small'], Description: 'Server size. micro is enough for one user.' },
    DbInstanceClass: { Type: 'String', Default: 'db.t4g.micro', AllowedValues: ['db.t4g.micro', 'db.t4g.small'], Description: 'Database size.' },
    // AWS's Free plan caps database backups (7 days was refused on 27 Nov). Start at 1 day;
    // set this to 7 after upgrading to the Paid plan, before real data goes in.
    BackupDays: { Type: 'Number', Default: 1, MinValue: 0, MaxValue: 35, Description: 'Days of database backups to keep. Free plan: 1. After upgrading to Paid: 7.' },
    Ami: { Type: 'AWS::SSM::Parameter::Value<AWS::EC2::Image::Id>', Default: '/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64', Description: 'Amazon Linux 2023 (leave as is).' },
  },
  Resources: {
    // ---- Network ----
    Vpc: { Type: 'AWS::EC2::VPC', Properties: { CidrBlock: '10.20.0.0/16', EnableDnsSupport: true, EnableDnsHostnames: true, Tags: tags('s1') } },
    Internet: { Type: 'AWS::EC2::InternetGateway', Properties: { Tags: tags('s1') } },
    InternetAttach: { Type: 'AWS::EC2::VPCGatewayAttachment', Properties: { VpcId: Ref('Vpc'), InternetGatewayId: Ref('Internet') } },
    PublicSubnet: { Type: 'AWS::EC2::Subnet', Properties: { VpcId: Ref('Vpc'), CidrBlock: '10.20.0.0/24', AvailabilityZone: az(0), MapPublicIpOnLaunch: false, Tags: tags('s1-public') } },
    PrivateSubnetA: { Type: 'AWS::EC2::Subnet', Properties: { VpcId: Ref('Vpc'), CidrBlock: '10.20.10.0/24', AvailabilityZone: az(0), Tags: tags('s1-private-a') } },
    PrivateSubnetB: { Type: 'AWS::EC2::Subnet', Properties: { VpcId: Ref('Vpc'), CidrBlock: '10.20.11.0/24', AvailabilityZone: az(1), Tags: tags('s1-private-b') } },
    PublicRoutes: { Type: 'AWS::EC2::RouteTable', Properties: { VpcId: Ref('Vpc'), Tags: tags('s1-public') } },
    PublicDefaultRoute: { Type: 'AWS::EC2::Route', DependsOn: 'InternetAttach', Properties: { RouteTableId: Ref('PublicRoutes'), DestinationCidrBlock: '0.0.0.0/0', GatewayId: Ref('Internet') } },
    PublicSubnetRoutes: { Type: 'AWS::EC2::SubnetRouteTableAssociation', Properties: { SubnetId: Ref('PublicSubnet'), RouteTableId: Ref('PublicRoutes') } },
    // The private subnets get a route table with no internet route at all.
    PrivateRoutes: { Type: 'AWS::EC2::RouteTable', Properties: { VpcId: Ref('Vpc'), Tags: tags('s1-private') } },
    PrivateSubnetARoutes: { Type: 'AWS::EC2::SubnetRouteTableAssociation', Properties: { SubnetId: Ref('PrivateSubnetA'), RouteTableId: Ref('PrivateRoutes') } },
    PrivateSubnetBRoutes: { Type: 'AWS::EC2::SubnetRouteTableAssociation', Properties: { SubnetId: Ref('PrivateSubnetB'), RouteTableId: Ref('PrivateRoutes') } },

    // ---- Firewalls ----
    WebFirewall: { Type: 'AWS::EC2::SecurityGroup', Properties: {
      GroupDescription: 'S1 server: web traffic only (no SSH)', VpcId: Ref('Vpc'),
      SecurityGroupIngress: [
        { IpProtocol: 'tcp', FromPort: 443, ToPort: 443, CidrIp: '0.0.0.0/0', Description: 'HTTPS' },
        { IpProtocol: 'tcp', FromPort: 80, ToPort: 80, CidrIp: '0.0.0.0/0', Description: 'HTTP (redirects to HTTPS; certificate renewal)' },
      ], Tags: tags('s1-web') } },
    DbFirewall: { Type: 'AWS::EC2::SecurityGroup', Properties: {
      GroupDescription: 'S1 database: reachable only from the S1 server', VpcId: Ref('Vpc'),
      SecurityGroupIngress: [{ IpProtocol: 'tcp', FromPort: 5432, ToPort: 5432, SourceSecurityGroupId: Ref('WebFirewall'), Description: 'PostgreSQL from the S1 server' }],
      Tags: tags('s1-db') } },

    // ---- Encryption key for Initial Call notes ----
    NotesKey: { Type: 'AWS::KMS::Key', DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain', Properties: {
      Description: 'S1: encrypts Initial Call notes (envelope encryption)', EnableKeyRotation: true,
      KeyPolicy: { Version: '2012-10-17', Statement: [{ Sid: 'AccountAdministers', Effect: 'Allow', Principal: { AWS: Sub('arn:aws:iam::${AWS::AccountId}:root') }, Action: 'kms:*', Resource: '*' }] },
      Tags: [{ Key: 'app', Value: 's1' }] } },
    NotesKeyAlias: { Type: 'AWS::KMS::Alias', Properties: { AliasName: 'alias/s1-notes', TargetKeyId: Ref('NotesKey') } },

    // ---- Release packages ----
    ReleaseBucket: { Type: 'AWS::S3::Bucket', DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain', Properties: {
      BucketEncryption: { ServerSideEncryptionConfiguration: [{ ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } }] },
      PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true },
      OwnershipControls: { Rules: [{ ObjectOwnership: 'BucketOwnerEnforced' }] },
      VersioningConfiguration: { Status: 'Enabled' },
      LifecycleConfiguration: { Rules: [{ Id: 'tidy-old-versions', Status: 'Enabled', NoncurrentVersionExpiration: { NoncurrentDays: 90 } }] },
      Tags: [{ Key: 'app', Value: 's1' }] } },
    ReleaseBucketPolicy: { Type: 'AWS::S3::BucketPolicy', Properties: { Bucket: Ref('ReleaseBucket'), PolicyDocument: { Version: '2012-10-17', Statement: [{
      Sid: 'HttpsOnly', Effect: 'Deny', Principal: '*', Action: 's3:*',
      Resource: [GetAtt('ReleaseBucket', 'Arn'), Sub('${ReleaseBucket.Arn}/*')], Condition: { Bool: { 'aws:SecureTransport': 'false' } } }] } } },

    // ---- Database ----
    DbSubnets: { Type: 'AWS::RDS::DBSubnetGroup', Properties: { DBSubnetGroupDescription: 'S1 database (private, no internet)', SubnetIds: [Ref('PrivateSubnetA'), Ref('PrivateSubnetB')], Tags: [{ Key: 'app', Value: 's1' }] } },
    DbSettings: { Type: 'AWS::RDS::DBParameterGroup', Properties: { Description: 'S1: encrypted connections only', Family: 'postgres17', Parameters: { 'rds.force_ssl': '1' } } },
    Database: { Type: 'AWS::RDS::DBInstance', DeletionPolicy: 'Snapshot', UpdateReplacePolicy: 'Snapshot', Properties: {
      Engine: 'postgres', EngineVersion: '17', DBInstanceClass: Ref('DbInstanceClass'),
      DBName: 's1', MasterUsername: 's1_master', ManageMasterUserPassword: true,
      AllocatedStorage: '20', StorageType: 'gp3', StorageEncrypted: true,
      DBSubnetGroupName: Ref('DbSubnets'), VPCSecurityGroups: [Ref('DbFirewall')], PubliclyAccessible: false, MultiAZ: false,
      DBParameterGroupName: Ref('DbSettings'),
      BackupRetentionPeriod: Ref('BackupDays'), PreferredBackupWindow: '16:00-17:00', PreferredMaintenanceWindow: 'sun:17:30-sun:18:30',
      CopyTagsToSnapshot: true, AutoMinorVersionUpgrade: true, DeletionProtection: true,
      Tags: [{ Key: 'app', Value: 's1' }] } },

    // ---- Server ----
    ServerRole: { Type: 'AWS::IAM::Role', Properties: {
      AssumeRolePolicyDocument: { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Principal: { Service: 'ec2.amazonaws.com' }, Action: 'sts:AssumeRole' }] },
      ManagedPolicyArns: ['arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore'],
      Policies: [{ PolicyName: 's1-server', PolicyDocument: { Version: '2012-10-17', Statement: [
        { Sid: 'NotesKey', Effect: 'Allow', Action: ['kms:GenerateDataKey', 'kms:Decrypt'], Resource: GetAtt('NotesKey', 'Arn') },
        { Sid: 'OwnSettings', Effect: 'Allow', Action: ['ssm:GetParameter', 'ssm:GetParameters', 'ssm:PutParameter'], Resource: Sub('arn:aws:ssm:${AWS::Region}:${AWS::AccountId}:parameter/s1/prod/*') },
        { Sid: 'DatabaseMasterLogin', Effect: 'Allow', Action: 'secretsmanager:GetSecretValue', Resource: GetAtt('Database', 'MasterUserSecret.SecretArn') },
        { Sid: 'ReadReleases', Effect: 'Allow', Action: ['s3:GetObject', 's3:GetObjectVersion'], Resource: Sub('${ReleaseBucket.Arn}/*') },
        { Sid: 'ListReleases', Effect: 'Allow', Action: 's3:ListBucket', Resource: GetAtt('ReleaseBucket', 'Arn') },
      ] } }] } },
    ServerProfile: { Type: 'AWS::IAM::InstanceProfile', Properties: { Roles: [Ref('ServerRole')] } },
    Server: { Type: 'AWS::EC2::Instance', DependsOn: ['PublicDefaultRoute', 'PublicSubnetRoutes'], Properties: {
      ImageId: Ref('Ami'), InstanceType: Ref('InstanceType'), IamInstanceProfile: Ref('ServerProfile'),
      // A temporary public address at first boot (for the setup downloads); the fixed address below replaces it.
      NetworkInterfaces: [{ DeviceIndex: '0', SubnetId: Ref('PublicSubnet'), GroupSet: [Ref('WebFirewall')], AssociatePublicIpAddress: true }],
      MetadataOptions: { HttpTokens: 'required', HttpPutResponseHopLimit: 1, HttpEndpoint: 'enabled' },
      BlockDeviceMappings: [{ DeviceName: '/dev/xvda', Ebs: { VolumeSize: 16, VolumeType: 'gp3', Encrypted: true, DeleteOnTermination: true } }],
      UserData: { 'Fn::Base64': Sub(userData, { DbHost: GetAtt('Database', 'Endpoint.Address'), DbSecretArn: GetAtt('Database', 'MasterUserSecret.SecretArn') }) },
      Tags: tags('s1-server') } },
    ServerAddress: { Type: 'AWS::EC2::EIP', DependsOn: 'InternetAttach', Properties: { Domain: 'vpc', Tags: tags('s1') } },
    ServerAddressAttach: { Type: 'AWS::EC2::EIPAssociation', Properties: { AllocationId: GetAtt('ServerAddress', 'AllocationId'), InstanceId: Ref('Server') } },

    // ---- The deploy command ----
    DeployCommand: { Type: 'AWS::SSM::Document', Properties: {
      Name: 'S1-Deploy', DocumentType: 'Command', DocumentFormat: 'JSON', TargetType: '/AWS::EC2::Instance',
      Content: {
        schemaVersion: '2.2',
        description: 'Install an S1 release: download from the release bucket, verify its SHA-256, then run its install script.',
        parameters: {
          Release: { type: 'String', description: 'Release file name, e.g. s1-20261127-abc1234.tar.gz', allowedPattern: '^s1-[A-Za-z0-9._-]+\\.tar\\.gz$' },
          Sha256: { type: 'String', description: 'The SHA-256 printed when the release was built', allowedPattern: '^[a-f0-9]{64}$' },
        },
        mainSteps: [{ action: 'aws:runShellScript', name: 'install', inputs: { timeoutSeconds: '900', runCommand: [
          'set -euo pipefail',
          Sub('export AWS_DEFAULT_REGION=${AWS::Region}'),
          'cd /opt/s1/releases',
          Sub('aws s3 cp "s3://${ReleaseBucket}/{{ Release }}" ./'),
          'echo "{{ Sha256 }}  {{ Release }}" | sha256sum -c -',
          'name="$(basename "{{ Release }}" .tar.gz)"',
          'rm -rf "$name" && mkdir "$name" && tar -xzf "{{ Release }}" -C "$name" && rm -f "{{ Release }}"',
          'bash "$name/deploy/install.sh"',
        ] } }],
      } } },
  },
  Outputs: {
    ServerAddress: { Description: 'Point brokersam.com.au (A record) at this address', Value: Ref('ServerAddress') },
    ReleaseBucket: { Description: 'Upload release packages here', Value: Ref('ReleaseBucket') },
    ServerId: { Description: 'The server to run S1-Deploy on', Value: Ref('Server') },
    NotesKeyId: { Description: 'Encryption key for Initial Call notes', Value: Ref('NotesKey') },
    DatabaseAddress: { Description: 'Database (private; reachable only from the server)', Value: GetAtt('Database', 'Endpoint.Address') },
  },
};

// ---- Checks before writing: every reference must point at something that exists ----
const names = new Set([...Object.keys(template.Resources), ...Object.keys(template.Parameters)]);
const pseudo = /^AWS::/;
const problems = [];
const visit = (node, path) => {
  if (Array.isArray(node)) return node.forEach((n, i) => visit(n, `${path}[${i}]`));
  if (!node || typeof node !== 'object') return;
  if ('Ref' in node && Object.keys(node).length === 1) { if (!names.has(node.Ref) && !pseudo.test(node.Ref)) problems.push(`${path}: Ref to unknown "${node.Ref}"`); return; }
  if ('Fn::GetAtt' in node) { const r = node['Fn::GetAtt'][0]; if (!template.Resources[r]) problems.push(`${path}: GetAtt on unknown "${r}"`); return; }
  if ('Fn::Sub' in node) {
    const [str, vars] = Array.isArray(node['Fn::Sub']) ? node['Fn::Sub'] : [node['Fn::Sub'], {}];
    for (const m of str.matchAll(/\$\{([^}!]+)\}/g)) {
      const base = m[1].split('.')[0];
      if (!(base in (vars ?? {})) && !names.has(base) && !pseudo.test(m[1])) problems.push(`${path}: Sub uses unknown "${m[1]}"`);
    }
    if (vars) visit(vars, path + '.vars');
    return;
  }
  for (const [k, v] of Object.entries(node)) visit(v, `${path}.${k}`);
};
visit(template.Resources, 'Resources'); visit(template.Outputs, 'Outputs');
for (const [n, r] of Object.entries(template.Resources)) for (const d of [].concat(r.DependsOn ?? [])) if (!template.Resources[d]) problems.push(`${n}: DependsOn unknown "${d}"`);
// The first-boot script must not contain shell ${...} that CloudFormation would try to fill in.
const subVars = new Set(['DomainName', 'DbSecretArn', 'DbHost', 'NotesKey', 'AWS::Region']);
for (const m of userData.matchAll(/\$\{([^}]+)\}/g)) if (!subVars.has(m[1])) problems.push(`UserData: unexpected \${${m[1]}}`);
if (Buffer.byteLength(userData) > 12000) problems.push('UserData is too large');
if (problems.length) { console.error('Template problems:\n  ' + problems.join('\n  ')); process.exit(1); }

// ─────────────────────────────────────────────────────────────────────────────
// A second, separate stack: lets GitHub release S1, and nothing else.
//
// It is its own stack on purpose: creating it never touches the server or the
// database, and deleting it switches GitHub's access off again.
//
// How it works: when a release runs on GitHub, GitHub signs a short-lived
// statement saying "this is the main branch of Sam's s1 repository". AWS checks
// that statement and hands back a 30-minute permission that can do exactly two
// things: add a release file to the release bucket, and start S1-Deploy on the
// S1 server. It cannot read the database, the secrets or the encryption key.
// No password or key is stored anywhere, on GitHub or on the Mac.
const GITHUB = { owner: 'SWAY64', ownerId: '356886181', repo: 's1', branch: 'main' };
const githubStack = {
  AWSTemplateFormatVersion: '2010-09-09',
  Description: 'S1: lets GitHub release S1 (upload a release file and start S1-Deploy). Delete this stack to switch that off.',
  Parameters: {
    ReleaseBucket: { Type: 'String', Default: 's1-releasebucket-vspucj9kmqp6', AllowedPattern: '^[a-z0-9.-]+$', Description: 'The S1 release bucket (leave as is).' },
    ServerId: { Type: 'String', Default: 'i-0e0a2aedbbc57c52e', AllowedPattern: '^i-[a-f0-9]+$', Description: 'The S1 server (leave as is).' },
  },
  Resources: {
    // AWS learns to recognise statements signed by GitHub.
    GitHubIdentity: { Type: 'AWS::IAM::OIDCProvider', Properties: {
      Url: 'https://token.actions.githubusercontent.com', ClientIdList: ['sts.amazonaws.com'], Tags: [{ Key: 'app', Value: 's1' }] } },
    DeployRole: { Type: 'AWS::IAM::Role', Properties: {
      Description: 'S1 releases from GitHub: upload a release file and start S1-Deploy. Nothing else.',
      MaxSessionDuration: 3600,
      AssumeRolePolicyDocument: { Version: '2012-10-17', Statement: [{
        Effect: 'Allow', Principal: { Federated: Ref('GitHubIdentity') }, Action: 'sts:AssumeRoleWithWebIdentity',
        Condition: {
          StringEquals: { 'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com' },
          // Only the main branch of Sam's own s1 repository. The number is his GitHub
          // account's permanent id, so a look-alike account or a re-registered name can't pass.
          // (The second line is the older wording of the same statement; repositories
          // created after July 2026 can't produce it, so it lets nobody else in.)
          StringLike: { 'token.actions.githubusercontent.com:sub': [
            `repo:${GITHUB.owner}@${GITHUB.ownerId}/${GITHUB.repo}@*:ref:refs/heads/${GITHUB.branch}`,
            `repo:${GITHUB.owner}/${GITHUB.repo}:ref:refs/heads/${GITHUB.branch}`,
          ] },
        },
      }] },
      Policies: [{ PolicyName: 's1-release', PolicyDocument: { Version: '2012-10-17', Statement: [
        { Sid: 'AddReleaseFile', Effect: 'Allow', Action: 's3:PutObject', Resource: Sub('arn:aws:s3:::${ReleaseBucket}/s1-*.tar.gz') },
        { Sid: 'StartDeploy', Effect: 'Allow', Action: 'ssm:SendCommand', Resource: [
          Sub('arn:aws:ssm:${AWS::Region}:${AWS::AccountId}:document/S1-Deploy'),
          Sub('arn:aws:ec2:${AWS::Region}:${AWS::AccountId}:instance/${ServerId}'),
        ] },
        { Sid: 'ReadDeployResult', Effect: 'Allow', Action: 'ssm:GetCommandInvocation', Resource: '*' },
      ] } }],
      Tags: [{ Key: 'app', Value: 's1' }] } },
  },
  Outputs: {
    DeployRole: { Description: 'Paste this value to Claude: it goes in the release steps on GitHub', Value: GetAtt('DeployRole', 'Arn') },
  },
};
{
  const known = new Set([...Object.keys(githubStack.Resources), ...Object.keys(githubStack.Parameters)]);
  const text = JSON.stringify(githubStack);
  for (const m of text.matchAll(/"Ref":"([^"]+)"|"Fn::GetAtt":\["([^"]+)"/g)) if (!known.has(m[1] ?? m[2])) { console.error(`GitHub stack: unknown reference ${m[1] ?? m[2]}`); process.exit(1); }
  for (const m of text.matchAll(/\$\{([^}]+)\}/g)) if (!known.has(m[1]) && !/^AWS::/.test(m[1])) { console.error(`GitHub stack: unknown \${${m[1]}}`); process.exit(1); }
  writeFileSync(join(here, 's1-github.json'), JSON.stringify(githubStack, null, 2) + '\n');
  console.log(`✓ wrote infra/s1-github.json (${Object.keys(githubStack.Resources).length} resources)`);
}

const out = join(here, 's1-stack.json');
writeFileSync(out, JSON.stringify(template, null, 2) + '\n');
console.log(`✓ wrote infra/s1-stack.json (${Object.keys(template.Resources).length} resources, ${Buffer.byteLength(JSON.stringify(template))} bytes)`);
