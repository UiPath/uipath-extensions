async function execute(context) {
  return await intsvc.http({ method: 'GET', url: '/v1/models' });
}
